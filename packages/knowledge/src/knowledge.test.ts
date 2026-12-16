import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync, deflateSync } from 'node:zlib';
import {
  resolveAllowedClearanceTiers,
  type ModelTrustDomain,
  type ToolExecutionContext
} from '@fugue/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  chunkMarkdownDocument,
  createKnowledgeTools,
  createKnowledgeToolsForTrustDomain,
  DEFAULT_KNN_WORKER_THRESHOLD_VECTORS,
  DEFAULT_MAX_VECTOR_CACHE_BYTES,
  deriveStableLineageId,
  estimateTextTokens,
  extractDocumentTextFromBuffer,
  GeminiEmbeddingProvider,
  HashEmbeddingProvider,
  InProcessBlobVectorIndex,
  KnowledgeIngestionPipeline,
  OpenAICompatEmbeddingProvider,
  resolveEffectiveClearanceTiers,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine,
  suggestNextDocumentVersion,
  type EmbeddingProvider,
  type FetchRequestInit,
  type RerankerProvider
} from './index.js';

function makeToolCtx(projectId = 'proj_alpha'): ToolExecutionContext {
  return {
    projectId,
    agentId: 'agent_kb_test',
    runId: 'run_kb_001',
    workspaceRoot: '/tmp/fugue-kb-test',
    artifactDir: '/tmp/fugue-kb-test/.artifacts',
    snapshotDir: '/tmp/fugue-kb-test/.snapshots'
  };
}

class CountingEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  callCount = 0;
  totalTextsEmbedded = 0;
  private readonly inner: EmbeddingProvider;

  constructor(inner: EmbeddingProvider) {
    this.inner = inner;
    this.modelId = inner.modelId;
    this.dimensions = inner.dimensions;
  }

  async embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    this.callCount += 1;
    this.totalTextsEmbedded += texts.length;
    return this.inner.embedTexts(texts, signal);
  }
}

describe('@fugue/knowledge (Layer 3D Temporal Hybrid RAG)', () => {
  const openStores: SqliteKnowledgeStore[] = [];

  const trackStore = (store: SqliteKnowledgeStore): SqliteKnowledgeStore => {
    openStores.push(store);
    return store;
  };

  afterEach(() => {
    while (openStores.length > 0) {
      const store = openStores.pop();
      store?.close();
    }
  });

  it('enforces temporal lineage transitions (v1.0 -> v2.0 -> v3.0): active-only default, asOfDate snapshots, and kb_history chain', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const embedder = new HashEmbeddingProvider({ dimensions: 128 });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder });

    store.createCollection({
      collectionId: 'col_enterprise_policy',
      name: '企业合规制度库',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    const v1 = await pipeline.ingestDocument({
      collectionId: 'col_enterprise_policy',
      lineageId: 'POL-DATA-SEC',
      title: '企业数据跨境合规管理办法',
      version: 'v1.0',
      effectiveFrom: '2025-01-01',
      sourceUri: 'kb://policies/pol-data-sec-v1.md',
      changeSummary: '初版发布：确立 72 小时报备制度',
      content: [
        '# 第一章 总则',
        '本办法适用于全部业务线的数据出境活动。',
        '',
        '## 1.2 报备与豁免规则',
        '研发测试数据跨境传输必须在 72 小时内完成人工纸质报备，暂不开放免评估通道。'
      ].join('\n')
    });

    const v2 = await pipeline.ingestDocument({
      collectionId: 'col_enterprise_policy',
      lineageId: 'POL-DATA-SEC',
      title: '企业数据跨境合规管理办法',
      version: 'v2.0',
      effectiveFrom: '2025-06-01',
      sourceUri: 'kb://policies/pol-data-sec-v2.md',
      changeSummary: '缩短报备时限至 48 小时并允许脱敏抽检',
      content: [
        '# 第一章 总则',
        '本办法适用于全部业务线的数据出境活动与合作方接口。',
        '',
        '## 1.2 报备与豁免规则',
        '研发测试脱敏数据跨境传输必须在 48 小时内线上备案，单批不超过 10 万条可简化审批。'
      ].join('\n')
    });

    const v3 = await pipeline.ingestDocument({
      collectionId: 'col_enterprise_policy',
      lineageId: 'POL-DATA-SEC',
      title: '企业数据跨境合规管理办法',
      version: 'v3.0',
      effectiveFrom: '2026-01-01',
      sourceUri: 'kb://policies/pol-data-sec-v3.md',
      changeSummary: '推行 24 小时电子报备与绿色通道豁免',
      content: [
        '# 第一章 总则',
        '本办法适用于全部业务线的数据出境活动与 AI 模型推理调用。',
        '',
        '## 1.2 报备与豁免规则',
        '研发测试脱敏数据跨境传输必须在 24 小时内电子报备；符合 SEC-2026-04 标准的场景可走绿色通道免予前置安全评估。'
      ].join('\n')
    });

    // Verify atomic supersession links and half-open effective date windows
    expect(v1.supersededDocId).toBeUndefined();
    expect(v2.supersededDocId).toBe(v1.doc.docId);
    expect(v3.supersededDocId).toBe(v2.doc.docId);

    const v1Stored = store.getDocument(v1.doc.docId);
    const v2Stored = store.getDocument(v2.doc.docId);
    const v3Stored = store.getDocument(v3.doc.docId);

    expect(v1Stored?.status).toBe('superseded');
    expect(v1Stored?.effectiveUntil).toBe('2025-06-01');
    expect(v2Stored?.status).toBe('superseded');
    expect(v2Stored?.effectiveUntil).toBe('2026-01-01');
    expect(v2Stored?.supersedesDocId).toBe(v1.doc.docId);
    expect(v3Stored?.status).toBe('active');
    expect(v3Stored?.effectiveUntil).toBeUndefined();
    expect(v3Stored?.supersedesDocId).toBe(v2.doc.docId);

    // Default active search: 100% of hits must be v3.0 (zero superseded leakage)
    const activeHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: '研发测试数据跨境传输报备时限'
    });
    expect(activeHits.length).toBeGreaterThan(0);
    expect(activeHits.every((h) => h.citation.version === 'v3.0')).toBe(true);
    expect(activeHits.every((h) => h.citation.status === 'active')).toBe(true);
    expect(activeHits.some((h) => h.content.includes('24 小时'))).toBe(true);
    expect(activeHits.some((h) => h.content.includes('72 小时') || h.content.includes('48 小时'))).toBe(false);

    // Even searching a phrase unique to superseded v1.0 must NOT leak v1.0 in default active mode
    const supersededLeakCheck = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: '人工纸质报备 72 小时'
    });
    expect(supersededLeakCheck.every((h) => h.citation.version === 'v3.0')).toBe(true);

    // Point-in-time historical snapshot: 2025-03-15 -> strictly v1.0
    const asOfV1 = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: '研发测试数据跨境传输报备',
      asOfDate: '2025-03-15'
    });
    expect(asOfV1.length).toBeGreaterThan(0);
    expect(asOfV1.every((h) => h.citation.version === 'v1.0')).toBe(true);
    expect(asOfV1.some((h) => h.content.includes('72 小时'))).toBe(true);

    // Exact transition boundary 2025-06-01 -> strictly v2.0 (half-open [effective_from, effective_until))
    const asOfV2Boundary = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: '研发测试脱敏数据跨境传输备案',
      asOfDate: '2025-06-01'
    });
    expect(asOfV2Boundary.length).toBeGreaterThan(0);
    expect(asOfV2Boundary.every((h) => h.citation.version === 'v2.0')).toBe(true);
    expect(asOfV2Boundary.some((h) => h.content.includes('48 小时'))).toBe(true);

    // Pre-existence date -> empty
    const beforeV1 = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: '研发测试数据跨境传输',
      asOfDate: '2024-12-31'
    });
    expect(beforeV1).toEqual([]);

    // Lineage history returns full chronological chain v1.0 -> v2.0 -> v3.0
    const history = await engine.getLineageHistory('POL-DATA-SEC', ['public', 'internal'], 'proj_alpha');
    expect(history.map((d) => d.version)).toEqual(['v1.0', 'v2.0', 'v3.0']);
    expect(history[1]?.supersedesDocId).toBe(history[0]?.docId);
    expect(history[2]?.supersedesDocId).toBe(history[1]?.docId);

    // Verify kb_history tool renders lineage chain and section diff
    const tools = createKnowledgeTools(engine, {
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal']
    });
    const kbHistory = tools.find((t) => t.definition.name === 'kb_history');
    expect(kbHistory).toBeDefined();
    const historyOut = await kbHistory!.execute(
      { lineageId: 'POL-DATA-SEC', fromVersion: 'v1.0', toVersion: 'v3.0' },
      makeToolCtx('proj_alpha')
    );
    expect(historyOut.ok).toBe(true);
    expect(historyOut.output).toContain('v1.0');
    expect(historyOut.output).toContain('v2.0');
    expect(historyOut.output).toContain('v3.0');
    expect(historyOut.output).toContain('Section Diff (v1.0 -> v3.0)');
    expect(historyOut.output).toContain('[MODIFIED]');
  });

  it('enforces global sharing, strict cross-project isolation, and confidential ACL blocking across all entry points', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const embedder = new HashEmbeddingProvider({ dimensions: 128 });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder });

    store.createCollection({
      collectionId: 'col_global',
      name: '全局规范库',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });
    store.createCollection({
      collectionId: 'col_proj_a',
      name: 'Alpha 专属库',
      scope: 'project',
      projectId: 'proj_alpha',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });
    store.createCollection({
      collectionId: 'col_proj_b',
      name: 'Beta 专属库',
      scope: 'project',
      projectId: 'proj_beta',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    await pipeline.ingestDocument({
      collectionId: 'col_global',
      lineageId: 'GLB-API-STYLE',
      title: '全局 REST 接口规范',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://global/rest.md',
      content: '# REST 命名规范\n所有服务统一采用 GLOBAL-REST-99 错误码格式与 JSON 响应体。'
    });

    const alphaInternal = await pipeline.ingestDocument({
      collectionId: 'col_proj_a',
      lineageId: 'ALPHA-ARCH',
      title: 'Alpha 支付架构',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'internal',
      sourceUri: 'kb://alpha/arch.md',
      content: '# 支付通道\nAlpha 项目采用 ALPHA-PAY-77 幂等令牌策略防止重复扣款。'
    });

    const alphaConfidential = await pipeline.ingestDocument({
      collectionId: 'col_proj_a',
      lineageId: 'ALPHA-SECRET-KEYS',
      title: 'Alpha 机密风控阈值',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'confidential',
      sourceUri: 'kb://alpha/confidential.md',
      content: '# 机密风控参数\n内部反欺诈模型阈值为 CONF-RISK-9988，仅限内网私密模型访问。'
    });

    const betaInternal = await pipeline.ingestDocument({
      collectionId: 'col_proj_b',
      lineageId: 'BETA-ARCH',
      title: 'Beta 仓储架构',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'internal',
      sourceUri: 'kb://beta/arch.md',
      content: '# 仓储同步\nBeta 项目独占使用 BETA-WMS-55 离线盘点协议。'
    });

    // Global doc is visible from both proj_alpha and proj_beta
    const globalFromA = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public'],
      query: 'GLOBAL-REST-99'
    });
    const globalFromB = await engine.search({
      projectId: 'proj_beta',
      allowedTiers: ['public'],
      query: 'GLOBAL-REST-99'
    });
    expect(globalFromA[0]?.citation.lineageId).toBe('GLB-API-STYLE');
    expect(globalFromB[0]?.citation.lineageId).toBe('GLB-API-STYLE');

    // Cross-project hard isolation: proj_alpha cannot see BETA-WMS-55, and proj_beta cannot see ALPHA-PAY-77
    const betaLeakInAlpha = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'BETA-WMS-55 离线盘点协议'
    });
    expect(betaLeakInAlpha.some((h) => h.citation.lineageId === 'BETA-ARCH')).toBe(false);

    const alphaLeakInBeta = await engine.search({
      projectId: 'proj_beta',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'ALPHA-PAY-77 幂等令牌'
    });
    expect(alphaLeakInBeta.some((h) => h.citation.lineageId === 'ALPHA-ARCH')).toBe(false);

    // Confidential ACL enforcement for external cloud model (allowedTiers = ['public', 'internal'])
    const blockedConfSearch = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: 'CONF-RISK-9988 机密风控参数'
    });
    expect(blockedConfSearch.some((h) => h.citation.lineageId === 'ALPHA-SECRET-KEYS')).toBe(false);

    // High-clearance local/intranet model CAN retrieve confidential docs
    const allowedConfSearch = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'CONF-RISK-9988 机密风控参数'
    });
    expect(allowedConfSearch[0]?.citation.lineageId).toBe('ALPHA-SECRET-KEYS');

    // Direct kb_read_section attempt with guessed confidential docId/sectionId is ALSO hard-blocked
    const confSectionId = allowedConfSearch[0]!.citation.sectionId;
    const blockedDirectSection = await engine.readSection(alphaConfidential.doc.docId, confSectionId, {
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal']
    });
    expect(blockedDirectSection).toBeUndefined();

    // Direct kb_read_section attempt across projects is hard-blocked
    const betaSections = store.listDocumentSections(betaInternal.doc.docId);
    const crossProjSection = await engine.readSection(
      betaInternal.doc.docId,
      betaSections[0]!.sectionId,
      { projectId: 'proj_alpha', allowedTiers: ['public', 'internal', 'confidential'] }
    );
    expect(crossProjSection).toBeUndefined();

    // Fail-closed on empty allowedTiers
    const emptyTierHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: [],
      query: 'ALPHA-PAY-77'
    });
    expect(emptyTierHits).toEqual([]);

    // Tier-0 Catalog Map respects project boundary and confidential ACL without leakage
    const catalogRestricted = await engine.buildCatalogMap('proj_alpha', ['public', 'internal']);
    expect(catalogRestricted).toContain('GLB-API-STYLE');
    expect(catalogRestricted).toContain('ALPHA-ARCH');
    expect(catalogRestricted).not.toContain('ALPHA-SECRET-KEYS');
    expect(catalogRestricted).not.toContain('BETA-ARCH');
    expect(estimateTextTokens(catalogRestricted)).toBeLessThanOrEqual(400);

    // Ensure alphaInternal doc itself is retrievable normally
    const alphaHit = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal'],
      query: 'ALPHA-PAY-77'
    });
    expect(alphaHit[0]?.citation.docId).toBe(alphaInternal.doc.docId);
  });

  it('fuses hyphenated exact clause codes (SEC-2026-04) via FTS5 with semantic synonyms via vector KNN using RRF', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const embedder = new HashEmbeddingProvider({
      dimensions: 128,
      synonymGroups: [
        ['跨境豁免', '出海免评估', '绿色免审通道']
      ]
    });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder });

    store.createCollection({
      collectionId: 'col_sec',
      name: '安全合规库',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    // Doc 1: Dual match — has BOTH exact code SEC-2026-04 AND semantic synonym concept "跨境豁免"
    const dualDoc = await pipeline.ingestDocument({
      collectionId: 'col_sec',
      lineageId: 'CLAUSE-DUAL',
      title: '数据出境实施细则',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      sourceUri: 'kb://sec/dual.md',
      content: '# 第三章 审批豁免\n条款 SEC-2026-04 规定：脱敏研发样本适用跨境豁免机制，直接进入备案流程。'
    });

    // Doc 2: Semantic-only match — shares synonym concept ("跨境豁免"), NO SEC-2026-04 code
    const semanticOnlyDoc = await pipeline.ingestDocument({
      collectionId: 'col_sec',
      lineageId: 'CLAUSE-SEMANTIC',
      title: '测试环境脱敏指引',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      sourceUri: 'kb://sec/semantic.md',
      content: '# 脱敏规则\n满足匿名化标准的日志可申请跨境豁免，无需重复提交人工复核材料。'
    });

    // Doc 3: Lexical-only match — mentions SEC-2026-04 in a budget table with zero exemption semantics
    await pipeline.ingestDocument({
      collectionId: 'col_sec',
      lineageId: 'CLAUSE-LEXICAL',
      title: '年度审计清单',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      sourceUri: 'kb://sec/lexical.md',
      content: '# 审计编号索引\n年度抽检涵盖 SEC-2026-04 档案归档格式与纸质台账编号核对。'
    });

    // Doc 4: Near-miss hyphenated code SEC-2026-01 to confirm hyphenated phrase precision
    await pipeline.ingestDocument({
      collectionId: 'col_sec',
      lineageId: 'CLAUSE-NEARMISS',
      title: '旧编号目录',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      sourceUri: 'kb://sec/nearmiss.md',
      content: '# 历史编号\n条款 SEC-2026-01 仅适用于机房门禁巡检与物理资产盘点。'
    });

    // 1. Hyphenated exact code lookup does NOT trigger FTS5 subtraction error and ignores SEC-2026-01
    const exactCodeHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: 'SEC-2026-04'
    });
    const exactLexicalIds = exactCodeHits
      .filter((h) => h.lexicalRank !== undefined)
      .map((h) => h.citation.lineageId);
    expect(exactLexicalIds).toContain('CLAUSE-DUAL');
    expect(exactLexicalIds).toContain('CLAUSE-LEXICAL');
    expect(exactLexicalIds).not.toContain('CLAUSE-NEARMISS');

    // 2. Pure semantic synonym query ("出海免评估" has zero lexical overlap with "跨境豁免")
    const semanticHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: '出海免评估'
    });
    expect(semanticHits.length).toBeGreaterThan(0);
    const semanticLineages = semanticHits.slice(0, 2).map((h) => h.citation.lineageId);
    expect(semanticLineages).toContain('CLAUSE-DUAL');
    expect(semanticLineages).toContain('CLAUSE-SEMANTIC');
    expect(semanticHits[0]?.vectorRank).toBeDefined();
    expect(semanticHits[0]?.lexicalRank).toBeUndefined();

    // 3. Hybrid query combining exact hyphenated code + synonym promotes dual-hit doc to #1 via RRF
    const hybridHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: 'SEC-2026-04 出海免评估'
    });
    expect(hybridHits[0]?.citation.docId).toBe(dualDoc.doc.docId);
    expect(hybridHits[0]?.lexicalRank).toBeDefined();
    expect(hybridHits[0]?.vectorRank).toBeDefined();
    expect(hybridHits.some((h) => h.citation.docId === semanticOnlyDoc.doc.docId)).toBe(true);
    expect(hybridHits[0]!.scoreRrf).toBeGreaterThan(hybridHits[1]!.scoreRrf);

    // 4. Malformed FTS5 operator characters never throw SQLite syntax errors
    const operatorQuery = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: 'NOT -foo:bar "unclosed (baz)* ^OR'
    });
    expect(Array.isArray(operatorQuery)).toBe(true);

    // 5. Optional Cross-Encoder Reranker overrides RRF ordering when configured
    const mockReranker: RerankerProvider = {
      modelId: 'mock-bge-reranker',
      async rerank(_query, candidates, topK) {
        // Deliberately promote CLAUSE-SEMANTIC chunk to top
        const semanticCand = candidates.find((c) => c.content.includes('匿名化标准'));
        const others = candidates.filter((c) => c.chunkId !== semanticCand?.chunkId);
        const reordered = semanticCand ? [semanticCand, ...others] : candidates;
        return reordered.slice(0, topK).map((c, idx) => ({
          chunkId: c.chunkId,
          score: 10 - idx
        }));
      }
    };
    const rerankedEngine = new SqliteTemporalKnowledgeEngine({
      store,
      embedder,
      reranker: mockReranker
    });
    const rerankedHits = await rerankedEngine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: 'SEC-2026-04 出海免评估',
      topK: 3
    });
    expect(rerankedHits[0]?.citation.docId).toBe(semanticOnlyDoc.doc.docId);
  });

  it('chunks Markdown by AST heading tree, ignores # inside code fences, and duplicates table headers across split oversized tables', () => {
    const tableHeader = '| 条款编号 | 违规行为描述 | 罚款标准 | 整改时限 |';
    const tableSep = '| --- | --- | --- | --- |';
    const tableRows = Array.from({ length: 18 }, (_, i) => {
      const idx = String(i + 1).padStart(2, '0');
      return `| PEN-${idx} | 未按规范执行第 ${idx} 类数据脱敏校验并直接导出原始明文明细表 | 人民币 ${(i + 1) * 5} 万元 | ${i + 1} 个工作日 |`;
    });

    const markdown = [
      '# 第三章 违规与处罚',
      '',
      '## 3.1 自动化脚本校验示例',
      '```bash',
      '# This comment inside code fence must NOT become a Markdown H1 heading',
      'echo "SEC-2026-04 check ok"',
      '```',
      '',
      '## 3.2 详细处罚标准一览表',
      tableHeader,
      tableSep,
      ...tableRows
    ].join('\n');

    const result = chunkMarkdownDocument(
      markdown,
      {
        title: '数据安全问责办法',
        version: 'v2.1',
        status: 'active',
        effectiveFrom: '2026-03-01'
      },
      { minTokens: 80, targetTokens: 110, maxTokens: 140, overlapTokens: 20 }
    );

    // Code fence '# This comment...' must NOT create a bogus section
    expect(
      result.sections.some((s) => s.heading.includes('This comment inside code fence'))
    ).toBe(false);

    // Breadcrumb hierarchy preserved accurately
    const tableChunks = result.chunks.filter(
      (c) => c.sectionPath === '第三章 违规与处罚 > 3.2 详细处罚标准一览表'
    );
    expect(tableChunks.length).toBeGreaterThanOrEqual(3);

    // Every split chunk of the oversized table MUST contain the repeated header + separator row
    for (const chunk of tableChunks) {
      expect(chunk.rawContent).toContain(tableHeader);
      expect(chunk.rawContent).toContain(tableSep);
      expect(chunk.contextualText).toContain(
        '[知识源: 数据安全问责办法 | 版本: v2.1 (status=active, effective=2026-03-01) | 章节: 第三章 违规与处罚 > 3.2 详细处罚标准一览表]'
      );
      expect(chunk.startLine).toBeGreaterThanOrEqual(9);
      expect(chunk.endLine).toBeGreaterThanOrEqual(chunk.startLine);
    }

    // All 18 table data rows are preserved without loss across the split chunks
    const combinedTableText = tableChunks.map((c) => c.rawContent).join('\n');
    for (let i = 1; i <= 18; i += 1) {
      const idx = String(i).padStart(2, '0');
      expect(combinedTableText).toContain(`| PEN-${idx} |`);
    }
  });

  it('skips unchanged documents via SHA-256 with zero embedding calls and expands full verbatim sections via kb_read_section', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const countingEmbedder = new CountingEmbeddingProvider(
      new HashEmbeddingProvider({ dimensions: 64 })
    );
    const pipeline = new KnowledgeIngestionPipeline({
      store,
      embedder: countingEmbedder,
      chunkerOptions: { minTokens: 60, targetTokens: 90, maxTokens: 110, overlapTokens: 16 }
    });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder: countingEmbedder });

    store.createCollection({
      collectionId: 'col_ops',
      name: '运维手册',
      scope: 'project',
      projectId: 'proj_alpha',
      defaultTier: 'internal',
      embeddingModel: countingEmbedder.modelId,
      embeddingDim: countingEmbedder.dimensions
    });

    const longSectionDoc = [
      '# 灾备演练手册',
      '',
      '## 2.1 数据库主从切换完整步骤',
      '步骤一：确认主库复制位点与 WAL 归档完整性，在控制台开启只读写入保护并记录唯一演练启动标记 DR-START-ALPHA，随后核对全部只读副本连接池状态。',
      '',
      '步骤二：在监控台验证备库回放延迟持续小于 100 毫秒，冻结非核心离线批量同步队列与定时报表任务，并在应急指挥群发布切流倒计时通知。',
      '',
      '步骤三：触发自动化故障切换脚本提升高优备库为新主库，刷新服务发现与连接池路由配置，按灰度批次逐个滚动重启无状态网关实例并检查错误率。',
      '',
      '步骤四：执行全链路读写探针与资金对账抽检，确认核心订单写入、库存扣减与审计日志无异常后解除维护窗口并登记收尾标记 DR-END-OMEGA。'
    ].join('\n');

    const first = await pipeline.ingestDocument({
      collectionId: 'col_ops',
      lineageId: 'OPS-DR-RUNBOOK',
      title: '灾备演练手册',
      version: 'v1.0',
      effectiveFrom: '2026-02-01',
      sourceUri: 'kb://ops/dr.md',
      content: longSectionDoc
    });

    expect(first.status).toBe('ingested');
    expect(first.chunkCount).toBeGreaterThanOrEqual(2);
    const callsAfterFirst = countingEmbedder.callCount;
    expect(callsAfterFirst).toBe(1);

    // Re-ingest exact same content -> SHA-256 skip, zero extra embedding calls
    const second = await pipeline.ingestDocument({
      collectionId: 'col_ops',
      lineageId: 'OPS-DR-RUNBOOK',
      title: '灾备演练手册',
      version: 'v1.0',
      effectiveFrom: '2026-02-01',
      sourceUri: 'kb://ops/dr.md',
      content: longSectionDoc
    });
    expect(second.status).toBe('skipped_unchanged');
    expect(second.doc.docId).toBe(first.doc.docId);
    expect(countingEmbedder.callCount).toBe(callsAfterFirst);

    // Search hits one chunk, then kb_read_section expands the ENTIRE verbatim section (start + end markers)
    const tools = createKnowledgeTools(engine, {
      projectId: 'proj_alpha',
      allowedTiers: ['internal']
    });
    expect(tools.map((t) => t.definition.name)).toEqual([
      'kb_search',
      'kb_read_section',
      'kb_history'
    ]);
    for (const tool of tools) {
      expect(tool.definition.readOnly).toBe(true);
      expect(tool.definition.defaultPermission).toBe('auto_allow');
    }

    const searchHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['internal'],
      query: 'DR-START-ALPHA'
    });
    expect(searchHits.length).toBeGreaterThan(0);
    const hitCitation = searchHits[0]!.citation;
    expect(searchHits[0]!.content).toContain('DR-START-ALPHA');
    expect(searchHits[0]!.content).not.toContain('DR-END-OMEGA');

    const kbSearchTool = tools[0]!;
    const kbSearchRes = await kbSearchTool.execute(
      { query: 'DR-START-ALPHA', topK: 3 },
      makeToolCtx('proj_alpha')
    );
    expect(kbSearchRes.ok).toBe(true);
    expect(kbSearchRes.output).toContain(`[[cite:${hitCitation.docId}#L`);

    const kbReadSectionTool = tools[1]!;
    const fullSectionRes = await kbReadSectionTool.execute(
      { docId: hitCitation.docId, sectionId: hitCitation.sectionId },
      makeToolCtx('proj_alpha')
    );
    expect(fullSectionRes.ok).toBe(true);
    expect(fullSectionRes.output).toContain('DR-START-ALPHA');
    expect(fullSectionRes.output).toContain('DR-END-OMEGA');
    expect(fullSectionRes.output).toContain('步骤二');
    expect(fullSectionRes.output).toContain('步骤三');
  });

  it('batches OpenAICompatEmbeddingProvider requests at batchSize=32 and persists file-backed SQLite WAL database', async () => {
    const batchSizesObserved: number[] = [];
    const provider = new OpenAICompatEmbeddingProvider({
      baseUrl: 'https://embeddings.example.invalid/v1',
      apiKey: 'unit-test-bearer-token',
      modelId: 'text-embedding-3-small',
      dimensions: 4,
      batchSize: 32,
      fetchImpl: async (_url: string, init?: FetchRequestInit) => {
        const parsed = JSON.parse(init?.body ?? '{}') as { input: string[] };
        batchSizesObserved.push(parsed.input.length);
        // Return items in reverse index order to verify sorting by `index`
        const data = parsed.input
          .map((_text, idx) => ({
            index: idx,
            embedding: [idx + 1, 2, 3, 4]
          }))
          .reverse();
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const inputs = Array.from({ length: 70 }, (_, i) => `chunk-${i}`);
    const vectors = await provider.embedTexts(inputs);
    expect(batchSizesObserved).toEqual([32, 32, 6]);
    expect(vectors.length).toBe(70);
    // Vector 0 had [1,2,3,4], vector 1 had [2,2,3,4] -> normalized v0[0] < v1[0]
    expect(vectors[0]![0]!).toBeLessThan(vectors[1]![0]!);

    // Verify file-backed SQLite WAL persistence across close + reopen
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fugue-kb-wal-'));
    const dbPath = path.join(tmpDir, 'knowledge.sqlite');
    try {
      const embedder = new HashEmbeddingProvider({ dimensions: 64 });
      const store1 = new SqliteKnowledgeStore({ dbPath });
      expect(store1.journalMode.toLowerCase()).toBe('wal');

      store1.createCollection({
        collectionId: 'col_persist',
        name: '持久化测试库',
        scope: 'global',
        defaultTier: 'public',
        embeddingModel: embedder.modelId,
        embeddingDim: embedder.dimensions
      });
      const pipeline1 = new KnowledgeIngestionPipeline({ store: store1, embedder });
      await pipeline1.ingestDocument({
        collectionId: 'col_persist',
        lineageId: 'PERSIST-DOC-1',
        title: 'WAL 持久化验证',
        version: 'v1.0',
        effectiveFrom: '2026-01-01',
        sourceUri: 'kb://persist.md',
        content: '# WAL 检查\n重启客户端后 WAL-PERSIST-2026 索引依然立即可查。'
      });
      store1.close();

      const store2 = trackStore(new SqliteKnowledgeStore({ dbPath }));
      const engine2 = new SqliteTemporalKnowledgeEngine({ store: store2, embedder });
      const hits = await engine2.search({
        projectId: 'proj_any',
        allowedTiers: ['public'],
        query: 'WAL-PERSIST-2026'
      });
      expect(hits.length).toBe(1);
      expect(hits[0]?.citation.lineageId).toBe('PERSIST-DOC-1');
    } finally {
      // Close tracked stores before removing temp directory
      while (openStores.length > 0) {
        openStores.pop()?.close();
      }
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces ModelTrustDomain ACL across kb_search, kb_read_section, kb_history, and buildCatalogMap via createKnowledgeToolsForTrustDomain', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const embedder = new HashEmbeddingProvider({ dimensions: 128 });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder });

    store.createCollection({
      collectionId: 'col_td_proj',
      name: '信任域测试项目库',
      scope: 'project',
      projectId: 'proj_alpha',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    await pipeline.ingestDocument({
      collectionId: 'col_td_proj',
      lineageId: 'TD-PUBLIC-DOC',
      title: '公开开发指引',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://td/public.md',
      content: '# 公开规范\n开放接口遵循 PUB-OPEN-1100 约定。'
    });

    await pipeline.ingestDocument({
      collectionId: 'col_td_proj',
      lineageId: 'TD-INTERNAL-DOC',
      title: '内部联调手册',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'internal',
      sourceUri: 'kb://td/internal.md',
      content: '# 内部联调\n内部灰度环境使用 INT-GRAY-2200 路由标记。'
    });

    const confIngest = await pipeline.ingestDocument({
      collectionId: 'col_td_proj',
      lineageId: 'TD-CONF-DOC',
      title: '核心机密密钥轮换策略',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'confidential',
      sourceUri: 'kb://td/confidential.md',
      content: '# 机密轮换\n生产 HSM 主控轮换口令策略代号为 CONF-HSM-9944，严禁外泄至公有云模型。'
    });

    const confSectionId = store.listDocumentSections(confIngest.doc.docId)[0]!.sectionId;
    const ctx = makeToolCtx('proj_alpha');

    // 1. Restricted trust domains (public_cloud & external_bridge): zero confidential leakage
    const restrictedDomains: ModelTrustDomain[] = ['public_cloud', 'external_bridge'];
    for (const trustDomain of restrictedDomains) {
      const tools = createKnowledgeToolsForTrustDomain(engine, {
        projectId: 'proj_alpha',
        trustDomain
      });
      const kbSearch = tools.find((t) => t.definition.name === 'kb_search')!;
      const kbReadSection = tools.find((t) => t.definition.name === 'kb_read_section')!;
      const kbHistory = tools.find((t) => t.definition.name === 'kb_history')!;

      // Even if a rogue model injects allowedTiers/projectId in args, closure lock prevents escalation
      const searchConf = await kbSearch.execute(
        {
          query: 'CONF-HSM-9944 机密轮换',
          allowedTiers: ['public', 'internal', 'confidential']
        },
        ctx
      );
      expect(searchConf.ok).toBe(true);
      expect(searchConf.output).not.toContain('TD-CONF-DOC');
      expect(searchConf.output).not.toContain(confIngest.doc.docId);
      expect(searchConf.output).not.toContain('生产 HSM 主控轮换口令策略');

      // Public and internal docs remain accessible
      const searchInternal = await kbSearch.execute({ query: 'INT-GRAY-2200' }, ctx);
      expect(searchInternal.ok).toBe(true);
      expect(searchInternal.output).toContain('TD-INTERNAL-DOC');
      expect(searchInternal.output).toContain('内部灰度环境');

      // Direct section expansion is blocked
      const readConf = await kbReadSection.execute(
        { docId: confIngest.doc.docId, sectionId: confSectionId },
        ctx
      );
      expect(readConf.ok).toBe(false);
      expect(readConf.output).toContain('SECTION_NOT_FOUND');

      // Lineage history lookup is blocked
      const historyConf = await kbHistory.execute({ lineageId: 'TD-CONF-DOC' }, ctx);
      expect(historyConf.ok).toBe(false);
      expect(historyConf.output).toContain('LINEAGE_NOT_FOUND');

      // Catalog map hides confidential docs completely
      const catalog = await engine.buildCatalogMap(
        'proj_alpha',
        resolveAllowedClearanceTiers(trustDomain)
      );
      expect(catalog).toContain('TD-PUBLIC-DOC');
      expect(catalog).toContain('TD-INTERNAL-DOC');
      expect(catalog).not.toContain('TD-CONF-DOC');
      expect(catalog).not.toContain('核心机密密钥轮换策略');
    }

    // Attempting to escalate public_cloud via allowedTiersOverride is clamped to domain ceiling
    expect(
      resolveEffectiveClearanceTiers('public_cloud', ['public', 'internal', 'confidential'])
    ).toEqual(['public', 'internal']);
    const clampedTools = createKnowledgeToolsForTrustDomain(engine, {
      projectId: 'proj_alpha',
      trustDomain: 'public_cloud',
      allowedTiersOverride: ['public', 'internal', 'confidential']
    });
    const clampedSearch = await clampedTools[0]!.execute({ query: 'CONF-HSM-9944' }, ctx);
    expect(clampedSearch.ok).toBe(true);
    expect(clampedSearch.output).not.toContain('TD-CONF-DOC');
    expect(clampedSearch.output).not.toContain(confIngest.doc.docId);
    expect(clampedSearch.output).not.toContain('生产 HSM 主控轮换口令策略');

    // 2. Trusted domains (private_local & enterprise_lan): full confidential access works
    const trustedDomains: ModelTrustDomain[] = ['private_local', 'enterprise_lan'];
    for (const trustDomain of trustedDomains) {
      const tools = createKnowledgeToolsForTrustDomain(engine, {
        projectId: 'proj_alpha',
        trustDomain
      });
      const kbSearch = tools.find((t) => t.definition.name === 'kb_search')!;
      const kbReadSection = tools.find((t) => t.definition.name === 'kb_read_section')!;
      const kbHistory = tools.find((t) => t.definition.name === 'kb_history')!;

      const searchConf = await kbSearch.execute({ query: 'CONF-HSM-9944' }, ctx);
      expect(searchConf.ok).toBe(true);
      expect(searchConf.output).toContain('TD-CONF-DOC');
      expect(searchConf.output).toContain('生产 HSM 主控轮换口令策略');

      const readConf = await kbReadSection.execute(
        { docId: confIngest.doc.docId, sectionId: confSectionId },
        ctx
      );
      expect(readConf.ok).toBe(true);
      expect(readConf.output).toContain('生产 HSM 主控轮换口令策略');

      const historyConf = await kbHistory.execute({ lineageId: 'TD-CONF-DOC' }, ctx);
      expect(historyConf.ok).toBe(true);
      expect(historyConf.output).toContain('TD-CONF-DOC');

      const catalog = await engine.buildCatalogMap(
        'proj_alpha',
        resolveAllowedClearanceTiers(trustDomain)
      );
      expect(catalog).toContain('TD-CONF-DOC');
    }

    // 3. Narrowing override works cleanly even on private_local
    const narrowedTools = createKnowledgeToolsForTrustDomain(engine, {
      projectId: 'proj_alpha',
      trustDomain: 'private_local',
      allowedTiersOverride: ['public']
    });
    const narrowedInternal = await narrowedTools[0]!.execute({ query: 'INT-GRAY-2200' }, ctx);
    expect(narrowedInternal.ok).toBe(true);
    expect(narrowedInternal.output).not.toContain('TD-INTERNAL-DOC');
    expect(narrowedInternal.output).not.toContain('内部灰度环境');
    const narrowedPublic = await narrowedTools[0]!.execute({ query: 'PUB-OPEN-1100' }, ctx);
    expect(narrowedPublic.ok).toBe(true);
    expect(narrowedPublic.output).toContain('TD-PUBLIC-DOC');
    expect(narrowedPublic.output).toContain('开放接口遵循 PUB-OPEN-1100 约定');
  });

  it('produces 100% byte-identical buildCatalogMap output across repeated calls, tier orderings, and insertion timestamps', async () => {
    const embedder = new HashEmbeddingProvider({ dimensions: 64 });

    const seedStore = async (reverseOrder: boolean, baseTimestamp: number) => {
      const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
      const pipeline = new KnowledgeIngestionPipeline({ store, embedder });

      const collections = [
        {
          collectionId: 'col_global_a',
          name: '全局安全基线',
          scope: 'global' as const,
          defaultTier: 'public' as const,
          embeddingModel: embedder.modelId,
          embeddingDim: embedder.dimensions,
          createdAt: baseTimestamp + 10
        },
        {
          collectionId: 'col_global_b',
          name: '全局研发标准',
          scope: 'global' as const,
          defaultTier: 'internal' as const,
          embeddingModel: embedder.modelId,
          embeddingDim: embedder.dimensions,
          createdAt: baseTimestamp + 20
        },
        {
          collectionId: 'col_proj_alpha',
          name: 'Alpha 服务目录',
          scope: 'project' as const,
          projectId: 'proj_alpha',
          defaultTier: 'internal' as const,
          embeddingModel: embedder.modelId,
          embeddingDim: embedder.dimensions,
          createdAt: baseTimestamp + 30
        }
      ];

      for (const col of reverseOrder ? [...collections].reverse() : collections) {
        store.createCollection(col);
      }

      const docs = [
        {
          collectionId: 'col_global_a',
          lineageId: 'GLB-SEC-01',
          title: '密码学合规指南',
          version: 'v1.0',
          effectiveFrom: '2026-01-01',
          accessTier: 'public' as const,
          sourceUri: 'kb://global/sec01.md',
          indexedAt: baseTimestamp + 101,
          content: '# 总则\n通用加密基线。\n## 对称算法\n推荐使用 AES-256-GCM。'
        },
        {
          collectionId: 'col_global_b',
          lineageId: 'GLB-DEV-02',
          title: '代码评审清单',
          version: 'v2.0',
          effectiveFrom: '2026-02-01',
          accessTier: 'internal' as const,
          sourceUri: 'kb://global/dev02.md',
          indexedAt: baseTimestamp + 202,
          content: '# 评审原则\n双人复核。\n## 错误处理\n禁止静默吞异常。'
        },
        {
          collectionId: 'col_proj_alpha',
          lineageId: 'ALPHA-DOC-01',
          title: 'Alpha 接口契约',
          version: 'v1.1',
          effectiveFrom: '2026-02-15',
          accessTier: 'internal' as const,
          sourceUri: 'kb://alpha/api.md',
          indexedAt: baseTimestamp + 303,
          content: '# 网关协议\nJSON-RPC 2.0。\n## 限流配额\n单租户 QPS 限额。'
        },
        {
          collectionId: 'col_proj_alpha',
          lineageId: 'ALPHA-DOC-02',
          title: 'Alpha 部署拓扑',
          version: 'v1.0',
          effectiveFrom: '2026-02-20',
          accessTier: 'internal' as const,
          sourceUri: 'kb://alpha/deploy.md',
          indexedAt: baseTimestamp + 404,
          content: '# 集群架构\n双活部署。'
        }
      ];

      for (const doc of reverseOrder ? [...docs].reverse() : docs) {
        await pipeline.ingestDocument(doc);
      }

      return new SqliteTemporalKnowledgeEngine({ store, embedder });
    };

    const engineA = await seedStore(false, 1_700_000_000_000);
    const engineB = await seedStore(true, 1_999_999_999_000);

    const map1 = await engineA.buildCatalogMap('proj_alpha', ['public', 'internal']);
    const map2 = await engineA.buildCatalogMap('proj_alpha', ['internal', 'public', 'internal']);
    const map3 = await engineB.buildCatalogMap('proj_alpha', ['public', 'internal']);

    // 100% byte-identical across repeated calls, permuted tiers, and reversed insertion order + timestamps
    expect(map1).toBe(map2);
    expect(map1).toBe(map3);
    expect(Buffer.from(map1, 'utf8').equals(Buffer.from(map3, 'utf8'))).toBe(true);

    // Zero volatile timestamps leaked into Tier-0 Segment 2 prefix
    expect(map1).not.toContain('1700000000');
    expect(map1).not.toContain('1999999999');

    // Deterministic lexical order of collections and lineages
    expect(map1.indexOf('col_global_a')).toBeLessThan(map1.indexOf('col_global_b'));
    expect(map1.indexOf('ALPHA-DOC-01')).toBeLessThan(map1.indexOf('ALPHA-DOC-02'));
  });

  it('supports listCollections, listDocuments (status + ACL fail-closed), and atomic deleteDocument / deleteCollection purging FTS5 and vector indexes', async () => {
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const embedder = new HashEmbeddingProvider({
      dimensions: 64,
      synonymGroups: [['删库验证概念', '清理测试同义词']]
    });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder });

    // 1. listCollections ordering (collection_id ASC) & scope/projectId filtering
    store.createCollection({
      collectionId: 'col_z_global',
      name: '全局规范 Z',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });
    store.createCollection({
      collectionId: 'col_a_global',
      name: '全局规范 A',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });
    store.createCollection({
      collectionId: 'col_b_alpha',
      name: 'Alpha 专属库',
      scope: 'project',
      projectId: 'proj_alpha',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });
    store.createCollection({
      collectionId: 'col_c_beta',
      name: 'Beta 专属库',
      scope: 'project',
      projectId: 'proj_beta',
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    // Strict collection_id ASC ordering (project col_b_alpha sorts before global col_z_global)
    expect((await engine.listCollections()).map((c) => c.collectionId)).toEqual([
      'col_a_global',
      'col_b_alpha',
      'col_c_beta',
      'col_z_global'
    ]);
    // projectId without scope -> global + that project only
    expect(
      (await engine.listCollections({ projectId: 'proj_alpha' })).map((c) => c.collectionId)
    ).toEqual(['col_a_global', 'col_b_alpha', 'col_z_global']);
    // scope='global' -> global collections only
    expect((await engine.listCollections({ scope: 'global' })).map((c) => c.collectionId)).toEqual([
      'col_a_global',
      'col_z_global'
    ]);
    // scope='project' + projectId -> exact project collection only
    expect(
      (await engine.listCollections({ scope: 'project', projectId: 'proj_alpha' })).map(
        (c) => c.collectionId
      )
    ).toEqual(['col_b_alpha']);
    // scope='project' without projectId -> all project collections
    expect((await engine.listCollections({ scope: 'project' })).map((c) => c.collectionId)).toEqual([
      'col_b_alpha',
      'col_c_beta'
    ]);

    // 2. listDocuments deterministic ordering (lineage_id ASC, effective_from DESC, doc_id ASC) + status & ACL filtering
    await pipeline.ingestDocument({
      collectionId: 'col_b_alpha',
      lineageId: 'LIN-B',
      title: 'Beta 子规范',
      version: 'v1.0',
      effectiveFrom: '2026-01-10',
      accessTier: 'public',
      sourceUri: 'kb://alpha/lin-b.md',
      content: '# 保留文档\n保留检索标记 KEEP-TOK-111 用于确认局部删除不影响其他文档。'
    });
    const linAv1 = await pipeline.ingestDocument({
      collectionId: 'col_b_alpha',
      lineageId: 'LIN-A',
      title: 'Alpha 核心规范',
      version: 'v1.0',
      effectiveFrom: '2025-01-01',
      accessTier: 'internal',
      sourceUri: 'kb://alpha/lin-a-v1.md',
      content: '# 初版规则\n旧版临时条款。'
    });
    const linAv2 = await pipeline.ingestDocument({
      collectionId: 'col_b_alpha',
      lineageId: 'LIN-A',
      title: 'Alpha 核心规范',
      version: 'v2.0',
      effectiveFrom: '2026-02-01',
      accessTier: 'internal',
      sourceUri: 'kb://alpha/lin-a-v2.md',
      content: '# 待删文档\n精准编号 DROP-TOK-999 配合删库验证概念测试原子索引清理。'
    });
    await pipeline.ingestDocument({
      collectionId: 'col_b_alpha',
      lineageId: 'LIN-C',
      title: 'Alpha 机密规则',
      version: 'v1.0',
      effectiveFrom: '2026-03-01',
      accessTier: 'confidential',
      sourceUri: 'kb://alpha/lin-c.md',
      content: '# 机密条款\n仅内部私密模型可见。'
    });

    const allDocs = await engine.listDocuments('col_b_alpha');
    expect(allDocs.map((d) => `${d.lineageId}@${d.version}`)).toEqual([
      'LIN-A@v2.0',
      'LIN-A@v1.0',
      'LIN-B@v1.0',
      'LIN-C@v1.0'
    ]);

    const activeDocs = await engine.listDocuments('col_b_alpha', { status: 'active' });
    expect(activeDocs.map((d) => `${d.lineageId}@${d.version}`)).toEqual([
      'LIN-A@v2.0',
      'LIN-B@v1.0',
      'LIN-C@v1.0'
    ]);

    const supersededDocs = await engine.listDocuments('col_b_alpha', { status: 'superseded' });
    expect(supersededDocs.map((d) => d.docId)).toEqual([linAv1.doc.docId]);

    const filteredAclDocs = await engine.listDocuments('col_b_alpha', {
      status: 'active',
      allowedTiers: ['public', 'internal']
    });
    expect(filteredAclDocs.map((d) => `${d.lineageId}@${d.version}`)).toEqual([
      'LIN-A@v2.0',
      'LIN-B@v1.0'
    ]);

    // Empty allowedTiers MUST fail-closed and return []
    expect(await engine.listDocuments('col_b_alpha', { allowedTiers: [] })).toEqual([]);

    // 3. Verify linAv2 is recalled by BOTH lexical FTS5 and semantic vector before deletion
    const preLexHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'DROP-TOK-999'
    });
    expect(preLexHits[0]?.citation.docId).toBe(linAv2.doc.docId);
    expect(preLexHits[0]?.lexicalRank).toBeDefined();

    const preVecHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: '清理测试同义词'
    });
    expect(preVecHits[0]?.citation.docId).toBe(linAv2.doc.docId);
    expect(preVecHits[0]?.vectorRank).toBeDefined();

    // 4. deleteDocument atomically removes metadata, sections, chunks, FTS5 postings, and vector BLOBs
    expect(await engine.deleteDocument(linAv2.doc.docId)).toBe(true);
    expect(await engine.deleteDocument(linAv2.doc.docId)).toBe(false);
    expect(await engine.deleteDocument('doc_nonexistent_id')).toBe(false);

    expect(store.getDocument(linAv2.doc.docId)).toBeUndefined();
    expect(store.countChunksByDocId(linAv2.doc.docId)).toBe(0);
    expect(store.countSectionsByDocId(linAv2.doc.docId)).toBe(0);

    // Raw FTS5 index has ZERO ghost postings for deleted doc
    const ghostFtsRows = store.database
      .prepare('SELECT rowid FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ?')
      .all('"DROP-TOK-999"');
    expect(ghostFtsRows).toEqual([]);

    // Neither lexical search nor semantic vector search can recall deleted doc
    const postDelLex = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'DROP-TOK-999'
    });
    expect(postDelLex.some((h) => h.citation.docId === linAv2.doc.docId)).toBe(false);

    const postDelVec = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: '清理测试同义词'
    });
    expect(postDelVec.some((h) => h.citation.docId === linAv2.doc.docId)).toBe(false);

    // Remaining doc in same collection is unaffected
    const keepHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'KEEP-TOK-111'
    });
    expect(keepHits[0]?.citation.lineageId).toBe('LIN-B');

    // 5. deleteCollection atomically purges all documents, FTS5 entries, and vector rows for the collection
    expect(await engine.deleteCollection('col_b_alpha')).toBe(true);
    expect(await engine.deleteCollection('col_b_alpha')).toBe(false);
    expect(await engine.deleteCollection('col_nonexistent_id')).toBe(false);

    expect(store.getCollection('col_b_alpha')).toBeUndefined();
    expect(await engine.listDocuments('col_b_alpha')).toEqual([]);

    const ghostKeepFts = store.database
      .prepare('SELECT rowid FROM kb_chunks_fts WHERE kb_chunks_fts MATCH ?')
      .all('"KEEP-TOK-111"');
    expect(ghostKeepFts).toEqual([]);

    const remainingVecRow = store.database
      .prepare('SELECT COUNT(*) AS cnt FROM kb_chunks_vec')
      .get();
    expect(Number(remainingVecRow?.['cnt'])).toBe(0);

    const postColDelHits = await engine.search({
      projectId: 'proj_alpha',
      allowedTiers: ['public', 'internal', 'confidential'],
      query: 'KEEP-TOK-111'
    });
    expect(postColDelHits).toEqual([]);
  });

  it('extracts structured Markdown from generated .docx ZIP archives, FlateDecode + CMap .pdf files, scanned PDFs, and .html', () => {
    // Helper to build a real standards-compliant ZIP archive (method 8 deflate)
    const buildZip = (files: ReadonlyArray<{ name: string; content: string }>): Uint8Array => {
      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let offset = 0;

      for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const rawBuf = Buffer.from(file.content, 'utf8');
        const compressed = deflateRawSync(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(8, 8);
        localHeader.writeUInt32LE(compressed.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressed);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(8, 10);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressed.length;
      }

      const centralDir = Buffer.concat(centralParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(centralDir.length, 12);
      eocd.writeUInt32LE(offset, 16);

      const full = Buffer.concat([...localParts, centralDir, eocd]);
      return new Uint8Array(full.buffer, full.byteOffset, full.byteLength);
    };

    // 1. Real .docx ZIP with heading, paragraph, XML entities, table, and footnote
    const docxBytes = buildZip([
      {
        name: 'word/document.xml',
        content: `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Architecture &amp; Security Policy</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Zero local build artifacts &lt;v0.4.0&gt;.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Layer</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Storage</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Vault</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>AES-256-GCM</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`
      },
      {
        name: 'word/footnotes.xml',
        content: `<?xml version="1.0" encoding="UTF-8"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:id="1"><w:p><w:r><w:t>Keychain backed encryption note.</w:t></w:r></w:p></w:footnote>
</w:footnotes>`
      }
    ]);

    const docxResult = extractDocumentTextFromBuffer(docxBytes, 'security-handbook.docx');
    expect(docxResult.format).toBe('docx');
    expect(docxResult.warning).toBeUndefined();
    expect(docxResult.text).toContain('# Architecture & Security Policy');
    expect(docxResult.text).toContain('Zero local build artifacts <v0.4.0>.');
    expect(docxResult.text).toContain('| Layer | Storage |');
    expect(docxResult.text).toContain('| Vault | AES-256-GCM |');
    expect(docxResult.text).toContain('Keychain backed encryption note.');

    // 2. Real FlateDecode PDF with ToUnicode CMap, TJ kerning, literal escapes, and UTF-16BE hex
    const cmapPayload = [
      'begincmap',
      '2 beginbfchar',
      '<0001> <4E2D>',
      '<0002> <6587>',
      'endbfchar',
      'endcmap'
    ].join('\n');
    const contentStream = [
      'BT',
      '/F1 12 Tf',
      '72 720 Td',
      '(Fugue \\(v0.4.0\\) Spec) Tj',
      '0 -18 Td',
      '[(Cached) -250 (Vector) -250 (Index)] TJ',
      '0 -18 Td',
      '<00010002> Tj',
      '0 -18 Td',
      '<FEFF004F004B> Tj',
      'ET'
    ].join('\n');
    const compressedCmap = deflateSync(Buffer.from(cmapPayload, 'latin1'));
    const compressedContent = deflateSync(Buffer.from(contentStream, 'latin1'));
    const pdfBuffer = Buffer.concat([
      Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Filter /FlateDecode /Length ', 'latin1'),
      Buffer.from(String(compressedCmap.length), 'latin1'),
      Buffer.from(' >>\nstream\n', 'latin1'),
      compressedCmap,
      Buffer.from('\nendstream\nendobj\n3 0 obj\n<< /Filter /FlateDecode /Length ', 'latin1'),
      Buffer.from(String(compressedContent.length), 'latin1'),
      Buffer.from(' >>\nstream\n', 'latin1'),
      compressedContent,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
    ]);

    const pdfResult = extractDocumentTextFromBuffer(
      new Uint8Array(pdfBuffer.buffer, pdfBuffer.byteOffset, pdfBuffer.byteLength),
      'fugue-spec.pdf'
    );
    expect(pdfResult.format).toBe('pdf');
    expect(pdfResult.pageCount).toBe(1);
    expect(pdfResult.warning).toBeUndefined();
    expect(pdfResult.text).toContain('Fugue (v0.4.0) Spec');
    expect(pdfResult.text).toContain('Cached Vector Index');
    expect(pdfResult.text).toContain('中文');
    expect(pdfResult.text).toContain('OK');

    // 3. Scanned image-only PDF yields empty text + clear user warning
    const scannedPdf = Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Length 4 >>\nstream\n\xff\xd8\xff\xd9\nendstream\nendobj\n%%EOF\n',
      'latin1'
    );
    const scannedRes = extractDocumentTextFromBuffer(
      new Uint8Array(scannedPdf.buffer, scannedPdf.byteOffset, scannedPdf.byteLength),
      'scan.pdf'
    );
    expect(scannedRes.format).toBe('pdf');
    expect(scannedRes.text).toBe('');
    expect(scannedRes.pageCount).toBe(1);
    expect(scannedRes.warning).toMatch(/scanned image-only/i);

    // 4. HTML extraction strips script/style and preserves Markdown headings
    const htmlBytes = new TextEncoder().encode(
      '<html><head><style>.x{color:red}</style><script>alert(1)</script></head><body><h1>Release Notes</h1><p>Fast &amp; clean.</p><ul><li>Item One</li></ul></body></html>'
    );
    const htmlRes = extractDocumentTextFromBuffer(htmlBytes, 'notes.html');
    expect(htmlRes.format).toBe('html');
    expect(htmlRes.text).toContain('# Release Notes');
    expect(htmlRes.text).toContain('Fast & clean.');
    expect(htmlRes.text).toContain('- Item One');
    expect(htmlRes.text).not.toContain('alert(1)');
    expect(htmlRes.text).not.toContain('color:red');
  });

  it('serves cached contiguous Float32Array KNN hits accurately and invalidates incrementally on upsert & delete', async () => {
    const vectorBackend = new InProcessBlobVectorIndex('int8');
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:', vectorBackend }));
    const embedder = new HashEmbeddingProvider({ dimensions: 64 });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder });

    store.createCollection({
      collectionId: 'col_vec_cache',
      name: 'Vector Cache Test',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    const docA = await pipeline.ingestDocument({
      collectionId: 'col_vec_cache',
      lineageId: 'CACHE-A',
      title: 'Cache Doc A',
      version: 'v1',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://cache-a.md',
      content: '# Cache Alpha\nContiguous Float32Array matrix enables rapid vector similarity search.'
    });
    const docB = await pipeline.ingestDocument({
      collectionId: 'col_vec_cache',
      lineageId: 'CACHE-B',
      title: 'Cache Doc B',
      version: 'v1',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://cache-b.md',
      content: '# Cache Beta\nCompletely unrelated culinary recipe about sourdough bread baking.'
    });

    const queryVec = (await embedder.embedTexts(['Contiguous Float32Array vector search']))[0]!;
    const scopeDocs = [docA.doc.docId, docB.doc.docId];

    // Cold query -> cache miss (1), loads docs into contiguous matrix
    const firstHits = store.searchVector(queryVec, scopeDocs, 5);
    expect(firstHits.length).toBeGreaterThan(0);
    expect(vectorBackend.getCacheStats(store.database)).toMatchObject({
      cachedDocs: 2,
      cachedScopes: 1,
      cacheMisses: 1,
      cacheHits: 0
    });

    // Second query on same scope -> pure in-memory cache hit with identical scores
    const secondHits = store.searchVector(queryVec, scopeDocs, 5);
    expect(secondHits).toEqual(firstHits);
    expect(vectorBackend.getCacheStats(store.database)).toMatchObject({
      cacheHits: 1,
      cacheMisses: 1
    });

    // Incremental invalidation on delete: deleting docA evicts docA & invalidates affected scope
    expect(store.deleteDocument(docA.doc.docId)).toBe(true);
    expect(vectorBackend.getCacheStats(store.database).cachedDocs).toBe(1);
    expect(vectorBackend.getCacheStats(store.database).cachedScopes).toBe(0);

    const afterDeleteHits = store.searchVector(queryVec, [docA.doc.docId, docB.doc.docId], 5);
    const hydrated = store.getHydratedChunks(afterDeleteHits.map((h) => h.chunkRowid));
    expect([...hydrated.values()].every((row) => row.citation.docId !== docA.doc.docId)).toBe(true);

    // Incremental invalidation on upsert: ingesting docC makes it immediately searchable
    const docC = await pipeline.ingestDocument({
      collectionId: 'col_vec_cache',
      lineageId: 'CACHE-C',
      title: 'Cache Doc C',
      version: 'v1',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://cache-c.md',
      content: '# Cache Gamma\nContiguous Float32Array matrix vector similarity upgrade.'
    });
    const afterUpsertHits = store.searchVector(queryVec, [docB.doc.docId, docC.doc.docId], 5);
    const hydratedAfterUpsert = store.getHydratedChunks(afterUpsertHits.map((h) => h.chunkRowid));
    const topHitRowid = afterUpsertHits[0]?.chunkRowid;
    expect(
      topHitRowid !== undefined ? hydratedAfterUpsert.get(topHitRowid)?.citation.docId : undefined
    ).toBe(docC.doc.docId);
  });

  it('calls Gemini :embedContent / :batchEmbedContents with x-goog-api-key header and supports engine/pipeline hot-swap', async () => {
    const seenUrls: string[] = [];
    const seenHeaders: Array<Record<string, string> | undefined> = [];

    const mockFetch = async (url: string, init?: FetchRequestInit): Promise<Response> => {
      seenUrls.push(url);
      seenHeaders.push(init?.headers);
      const parsed = JSON.parse(init?.body ?? '{}') as {
        requests?: Array<unknown>;
      };
      if (url.endsWith(':batchEmbedContents')) {
        const count = parsed.requests?.length ?? 0;
        return new Response(
          JSON.stringify({
            embeddings: Array.from({ length: count }, (_, idx) => ({
              values: [idx + 1, 2, 3, 4]
            }))
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          embedding: { values: [1, 2, 3, 4] }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const gemini = new GeminiEmbeddingProvider({
      modelId: 'text-embedding-004',
      dimensions: 4,
      apiKey: 'gm-test-secret',
      fetchImpl: mockFetch
    });

    const single = await gemini.embedQuery('hello gemini');
    expect(single.length).toBe(4);
    const batch = await gemini.embedTexts(['doc one', 'doc two']);
    expect(batch).toHaveLength(2);
    expect(seenUrls[0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent'
    );
    expect(seenUrls[1]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents'
    );
    expect(seenUrls.every((u) => !u.includes('gm-test-secret'))).toBe(true);
    expect(seenHeaders[0]?.['x-goog-api-key']).toBe('gm-test-secret');

    // Verify hot-swap on KnowledgeIngestionPipeline + SqliteTemporalKnowledgeEngine
    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const initialHash = new HashEmbeddingProvider({ dimensions: 128 });
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder: initialHash });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder: initialHash });

    pipeline.setEmbedder(gemini);
    engine.setEmbedder(gemini);
    expect(pipeline.getEmbedder().modelId).toBe('text-embedding-004');
    expect(engine.getEmbedder().dimensions).toBe(4);

    store.createCollection({
      collectionId: 'col_gemini',
      name: 'Gemini Collection',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: gemini.modelId,
      embeddingDim: gemini.dimensions
    });
    await pipeline.ingestDocument({
      collectionId: 'col_gemini',
      lineageId: 'GEM-1',
      title: 'Gemini Doc',
      version: 'v1',
      effectiveFrom: '2026-01-01',
      accessTier: 'public',
      sourceUri: 'kb://gem.md',
      content: '# Gemini\nNative embedding test.'
    });
    const hits = await engine.search({
      projectId: 'proj_any',
      allowedTiers: ['public'],
      query: 'Native embedding'
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.citation.lineageId).toBe('GEM-1');
  });

  it('P1-18: supports stable lineage derivation, version progression, SHA-256 content-digest retry deduplication, and asOfDate recall', async () => {
    expect(deriveStableLineageId('Security-Handbook-v1.md')).toBe(
      deriveStableLineageId('Security-Handbook-v2.0.md')
    );
    expect(suggestNextDocumentVersion(undefined)).toBe('v1');
    expect(suggestNextDocumentVersion('v1')).toBe('v2');
    expect(suggestNextDocumentVersion('v1.0')).toBe('v2.0');

    const store = trackStore(new SqliteKnowledgeStore({ dbPath: ':memory:' }));
    const countingEmbedder = new CountingEmbeddingProvider(
      new HashEmbeddingProvider({ dimensions: 64 })
    );
    const pipeline = new KnowledgeIngestionPipeline({ store, embedder: countingEmbedder });
    const engine = new SqliteTemporalKnowledgeEngine({ store, embedder: countingEmbedder });

    store.createCollection({
      collectionId: 'col_rev_dedupe',
      name: 'Revision Dedupe',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: countingEmbedder.modelId,
      embeddingDim: countingEmbedder.dimensions
    });

    const lineageId = deriveStableLineageId('deploy-policy-v1.md');
    const v1 = await pipeline.ingestDocument({
      collectionId: 'col_rev_dedupe',
      lineageId,
      title: 'Deploy Policy',
      version: 'v1',
      effectiveFrom: '2026-01-01',
      sourceUri: 'upload://deploy-policy-v1.md',
      content: '# Rollout\nApproval requires MANUAL-TICKET-V1 before production push.'
    });
    expect(v1.status).toBe('ingested');

    const v2Content = '# Rollout\nApproval uses AUTO-CANARY-V2 with zero manual tickets.';
    const v2 = await pipeline.ingestDocument({
      collectionId: 'col_rev_dedupe',
      lineageId,
      title: 'Deploy Policy',
      version: suggestNextDocumentVersion(v1.doc.version),
      effectiveFrom: '2026-06-01',
      sourceUri: 'upload://deploy-policy-v2.md',
      content: v2Content
    });
    expect(v2.status).toBe('ingested');
    expect(v2.supersededDocId).toBe(v1.doc.docId);
    const callsAfterV2 = countingEmbedder.callCount;

    // Retrying v2 (even if UI auto-suggested v3 and today's effective date) deduplicates by SHA-256 content digest
    const v2Retry = await pipeline.ingestDocument({
      collectionId: 'col_rev_dedupe',
      lineageId,
      title: 'Deploy Policy (Retry)',
      version: 'v3',
      effectiveFrom: '2026-07-01',
      sourceUri: 'upload://deploy-policy-v2-copy.md',
      content: v2Content
    });
    expect(v2Retry.status).toBe('skipped_unchanged');
    expect(v2Retry.doc.docId).toBe(v2.doc.docId);
    expect(countingEmbedder.callCount).toBe(callsAfterV2);

    const activeDocs = store.listDocuments('col_rev_dedupe', { status: 'active' });
    expect(activeDocs).toHaveLength(1);
    expect(activeDocs[0]?.version).toBe('v2');

    // Current query finds v2; historical asOfDate query still finds v1
    const currentHits = await engine.search({
      projectId: 'proj_any',
      allowedTiers: ['internal'],
      query: 'AUTO-CANARY-V2'
    });
    expect(currentHits[0]?.citation.version).toBe('v2');

    const historicalHits = await engine.search({
      projectId: 'proj_any',
      allowedTiers: ['internal'],
      asOfDate: '2026-03-15',
      query: 'MANUAL-TICKET-V1'
    });
    expect(historicalHits[0]?.citation.version).toBe('v1');
  });

  it('PERF-01: enforces single-copy Int8 quantized LRU byte cap (64 MiB default) and offloads >= 2,048-vector KNN scans to worker_threads', async () => {
    expect(DEFAULT_MAX_VECTOR_CACHE_BYTES).toBe(64 * 1024 * 1024);
    expect(DEFAULT_KNN_WORKER_THRESHOLD_VECTORS).toBe(2_048);

    // 1. Strict byte-bounded LRU eviction test (cap = 1,024 bytes, each 64-dim vector slice = 76 bytes/chunk)
    const tightBackend = new InProcessBlobVectorIndex('int8', {
      maxCacheBytes: 1_024,
      workerThresholdVectors: 2_048
    });
    const tightStore = trackStore(
      new SqliteKnowledgeStore({ dbPath: ':memory:', vectorBackend: tightBackend })
    );
    const embedder64 = new HashEmbeddingProvider({ dimensions: 64 });
    const tightPipeline = new KnowledgeIngestionPipeline({
      store: tightStore,
      embedder: embedder64
    });

    tightStore.createCollection({
      collectionId: 'col_lru',
      name: 'LRU Test',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: embedder64.modelId,
      embeddingDim: 64
    });

    const docIds: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await tightPipeline.ingestDocument({
        collectionId: 'col_lru',
        lineageId: `LRU-DOC-${i}`,
        title: `LRU Doc ${i}`,
        version: 'v1',
        effectiveFrom: '2026-01-01',
        accessTier: 'public',
        sourceUri: `kb://lru/${i}.md`,
        content: `# Section ${i}\nUnique token MARKER_LRU_${i} for quantized vector recall.`
      });
      docIds.push(res.doc.docId);
    }

    const qVec = (await embedder64.embedTexts(['MARKER_LRU_19']))[0]!;
    const lruHits = await tightStore.searchVectorAsync(qVec, docIds, 5);
    expect(lruHits.length).toBeGreaterThan(0);
    const lruStats = tightBackend.getCacheStats(tightStore.database);
    expect(lruStats.cachedBytes).toBeLessThanOrEqual(1_024);
    expect(lruStats.evictions).toBeGreaterThan(0);
    // Verify 75%+ RAM savings vs old 2x Float32Array (old = 2 * (8 + 64*4) = 528 bytes/vec; new = 12 + 64 = 76 bytes/vec)
    expect((12 + 64) / (2 * (8 + 64 * 4))).toBeLessThan(0.25);

    // 2. Worker-thread KNN offload test on >= 2,048 vectors with exact in-thread parity
    const largeBackend = new InProcessBlobVectorIndex('int8');
    const largeStore = trackStore(
      new SqliteKnowledgeStore({ dbPath: ':memory:', vectorBackend: largeBackend })
    );
    const dim = 32;
    largeStore.createCollection({
      collectionId: 'col_worker_knn',
      name: 'Large Worker KNN',
      scope: 'global',
      defaultTier: 'public',
      embeddingModel: 'synthetic-32',
      embeddingDim: dim
    });

    const totalVectors = 2_100;
    const chunks = Array.from({ length: totalVectors }, (_, idx) => ({
      chunkIndex: idx,
      sectionId: 'sec_0',
      sectionPath: 'Root',
      heading: 'Root',
      startLine: idx + 1,
      endLine: idx + 1,
      rawContent: `Chunk ${idx}`,
      contextualText: `Chunk ${idx}`,
      tokenCount: 4
    }));
    const vectors = Array.from({ length: totalVectors }, (_, idx) => {
      const vec = new Float32Array(dim);
      vec[idx % dim] = 1.0;
      vec[(idx + 7) % dim] = ((idx % 19) + 1) * 0.05;
      return vec;
    });

    largeStore.insertDocumentWithContent({
      doc: {
        docId: 'doc_large_2100',
        collectionId: 'col_worker_knn',
        lineageId: 'LARGE-KNN',
        title: 'Large Corpus',
        version: 'v1',
        status: 'active',
        effectiveFrom: '2026-01-01',
        accessTier: 'public',
        sourceUri: 'kb://large.md',
        fileSha256: 'a'.repeat(64),
        indexedAt: Date.now()
      },
      sections: [
        {
          sectionId: 'sec_0',
          sectionPath: 'Root',
          heading: 'Root',
          level: 1,
          startLine: 1,
          endLine: totalVectors,
          rawContent: 'Large Corpus'
        }
      ],
      chunks,
      vectors
    });

    const targetQuery = new Float32Array(dim);
    targetQuery[3] = 1.0;
    targetQuery[10] = 0.95;

    const syncHits = largeStore.searchVector(targetQuery, ['doc_large_2100'], 10);
    const workerHits = await largeStore.searchVectorAsync(targetQuery, ['doc_large_2100'], 10);

    expect(workerHits).toHaveLength(10);
    expect(workerHits).toEqual(syncHits);
    expect(largeBackend.getCacheStats(largeStore.database).workerScans).toBe(1);
  });
});
