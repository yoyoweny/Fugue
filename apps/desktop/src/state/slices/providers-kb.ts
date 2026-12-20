import type {
  EmbeddingProviderConfig,
  KbEmbeddingActiveStatus,
  KbGetEmbeddingConfigRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta
} from '@fugue/protocol';
import { defaultKbEmbeddingResult } from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { KnowledgeDocumentExcerpt } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export { createKbCollection, ingestKbDocument, ingestKbFile } from './providers-kb-ingest';

export async function refreshKbEmbeddingConfig(
  ctx: WorkbenchStoreContext
): Promise<KbGetEmbeddingConfigRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const raw = await client.getKbEmbeddingConfig();
    const res =
      raw && typeof raw === 'object' && raw.config && raw.status
        ? raw
        : defaultKbEmbeddingResult();
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    ctx.setState((prev) => ({
      ...prev,
      kbEmbeddingConfig: res.config,
      kbEmbeddingStatus: res.status
    }));
    return res;
  }
  return {
    config: state.kbEmbeddingConfig,
    status: state.kbEmbeddingStatus
  };
}

export async function updateKbEmbeddingConfig(
  ctx: WorkbenchStoreContext,
  params: KbUpdateEmbeddingConfigRpcParams
): Promise<KbUpdateEmbeddingConfigRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.updateKbEmbeddingConfig(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    ctx.setState((prev) => ({
      ...prev,
      kbEmbeddingConfig: res.config,
      kbEmbeddingStatus: res.status,
      statusBanner: `Updated knowledge embedding engine (${res.status.activeMode}).`
    }));
    return res;
  }

  const nextConfig: EmbeddingProviderConfig = {
    mode: params.mode,
    ...(params.baseUrl ? { baseUrl: params.baseUrl } : {}),
    ...(params.model ? { model: params.model } : {}),
    ...(params.credentialProviderId
      ? { credentialProviderId: params.credentialProviderId }
      : {}),
    ...(typeof params.dimensions === 'number' && params.dimensions > 0
      ? { dimensions: params.dimensions }
      : {})
  };
  const activeMode: KbEmbeddingActiveStatus['activeMode'] =
    params.mode === 'openai-compat'
      ? 'openai-compat'
      : params.mode === 'gemini'
        ? 'gemini'
        : 'hash';
  const nextStatus: KbEmbeddingActiveStatus = {
    activeMode,
    modelId:
      nextConfig.model ??
      (activeMode === 'openai-compat'
        ? 'text-embedding-3-small'
        : activeMode === 'gemini'
          ? 'text-embedding-004'
          : 'local-hash-256'),
    dimensions:
      nextConfig.dimensions ??
      (activeMode === 'openai-compat' ? 1536 : activeMode === 'gemini' ? 768 : 256),
    configured: activeMode !== 'hash',
    ...(nextConfig.baseUrl ? { baseUrl: nextConfig.baseUrl } : {}),
    ...(nextConfig.credentialProviderId
      ? { credentialProviderId: nextConfig.credentialProviderId }
      : {})
  };
  ctx.setState((prev) => ({
    ...prev,
    kbEmbeddingConfig: nextConfig,
    kbEmbeddingStatus: nextStatus,
    statusBanner: `Updated knowledge embedding engine (${nextStatus.activeMode}).`
  }));
  return { config: nextConfig, status: nextStatus };
}

export async function deleteKbDocument(ctx: WorkbenchStoreContext, docId: string): Promise<void> {
  const cleanDocId = docId.trim();
  if (!cleanDocId) {
    return;
  }
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.deleteKbDocument({ docId: cleanDocId });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }
  ctx.setState((prev) => ({
    ...prev,
    kbDocuments: prev.kbDocuments.filter((d) => d.docId !== cleanDocId),
    kbExcerpts: omitRecordKey(prev.kbExcerpts, cleanDocId),
    statusBanner: 'Deleted knowledge document.'
  }));
}

export async function loadCitationExcerpt(
  ctx: WorkbenchStoreContext,
  docId: string,
  startLine: number,
  endLine: number
): Promise<KnowledgeDocumentExcerpt | undefined> {
  const state = ctx.getState();
  const cached = ownRecordGet(state.kbExcerpts, docId);
  if (cached && cached.lines.length > 0) {
    return cached;
  }
  const client = ctx.getClient();
  if (state.connectionMode !== 'live' || !client) {
    return undefined;
  }

  const doc = state.kbDocuments.find((d) => d.docId === docId);
  const projectId = state.activeProjectId || GENERAL_PROJECT_ID;

  const searchHits = await client
    .searchKb({
      projectId,
      query: doc?.title?.trim() || docId,
      ...(doc?.lineageId ? { lineageId: doc.lineageId } : {}),
      topK: 12
    })
    .catch(() => []);
  if (ctx.isDisposed() || ctx.getClient() !== client) {
    return undefined;
  }

  const docHits = searchHits.filter((hit) => hit.citation.docId === docId);
  const overlappingHit =
    docHits.find((hit) => hit.citation.startLine <= endLine && hit.citation.endLine >= startLine) ??
    docHits[0];

  const candidateSectionIds = Array.from(
    new Set(
      [overlappingHit?.citation.sectionId, 'sec_0', 'sec_1', 'section-0', 'section-1', 'root'].filter(
        (id): id is string => Boolean(id && id.trim().length > 0)
      )
    )
  );

  let excerpt: KnowledgeDocumentExcerpt | undefined;
  for (const sectionId of candidateSectionIds) {
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return undefined;
    }
    const section = await client.readKbSection({ docId, sectionId, projectId }).catch(() => null);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return undefined;
    }
    if (section && section.content) {
      const rawLines = section.content.replace(/\r\n/g, '\n').split('\n');
      const maybeStartLine = (section as { startLine?: number }).startLine;
      const firstLineNumber =
        typeof maybeStartLine === 'number' && maybeStartLine >= 1
          ? maybeStartLine
          : Math.max(1, startLine);
      excerpt = {
        docId: section.docId,
        sectionId: section.sectionId,
        sectionPath: section.sectionPath || doc?.title || docId,
        lines: rawLines.map((content, idx) => ({
          lineNumber: firstLineNumber + idx,
          content
        }))
      };
      break;
    }
  }

  if (!excerpt && overlappingHit && overlappingHit.content) {
    const rawLines = overlappingHit.content.replace(/\r\n/g, '\n').split('\n');
    const firstLineNumber = Math.max(1, overlappingHit.citation.startLine || startLine);
    excerpt = {
      docId,
      sectionId: overlappingHit.citation.sectionId,
      sectionPath: overlappingHit.citation.sectionPath || doc?.title || docId,
      lines: rawLines.map((content, idx) => ({
        lineNumber: firstLineNumber + idx,
        content
      }))
    };
  }

  if (excerpt && !ctx.isDisposed() && ctx.getClient() === client) {
    const resolvedExcerpt = excerpt;
    ctx.setState((prev) => ({
      ...prev,
      kbExcerpts: withOwnRecordValue(prev.kbExcerpts, docId, resolvedExcerpt)
    }));
  }

  return excerpt;
}

export async function refreshProjectKnowledge(
  ctx: WorkbenchStoreContext,
  projectId: string
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.getState().connectionMode !== 'live') {
    return;
  }
  try {
    const [globalCols, projectCols] = await Promise.all([
      client.listKbCollections({ scope: 'global' }).catch(() => []),
      client.listKbCollections({ projectId }).catch(() => [])
    ]);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    const incomingColsMap = new Map<string, KnowledgeCollection>();
    for (const col of [...globalCols, ...projectCols]) {
      incomingColsMap.set(col.collectionId, col);
    }
    const incomingCols = Array.from(incomingColsMap.values());
    const docLists = await Promise.all(
      incomingCols.map((c) =>
        client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
      )
    );
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    const incomingDocs = docLists.flat();

    ctx.setState((prev) => {
      const preservedOtherCols = prev.kbCollections.filter(
        (c) => c.scope === 'project' && c.projectId !== projectId
      );
      const mergedColsMap = new Map<string, KnowledgeCollection>();
      for (const col of [...preservedOtherCols, ...incomingCols]) {
        mergedColsMap.set(col.collectionId, col);
      }
      const refreshedColIds = new Set(incomingCols.map((c) => c.collectionId));
      const preservedOtherDocs = prev.kbDocuments.filter(
        (d) => !refreshedColIds.has(d.collectionId)
      );
      const mergedDocsMap = new Map<string, KnowledgeDocumentMeta>();
      for (const doc of [...preservedOtherDocs, ...incomingDocs]) {
        mergedDocsMap.set(doc.docId, doc);
      }
      return {
        ...prev,
        kbCollections: Array.from(mergedColsMap.values()),
        kbDocuments: Array.from(mergedDocsMap.values())
      };
    });
  } catch {
    // Non-fatal background sync.
  }
}
