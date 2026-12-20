import type {
  AccessClearanceTier,
  KbIngestFileRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope
} from '@fugue/protocol';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput
} from '../../components/KnowledgeManagerView';
import { generateClientId, inferFormatFromFileName } from '../helpers/interaction-and-utils';
import type { KnowledgeDocumentExcerpt } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';

export async function createKbCollection(
  ctx: WorkbenchStoreContext,
  input: CreateKbCollectionInput
): Promise<KnowledgeCollection> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error('Collection name is required.');
  }
  const state = ctx.getState();
  const client = ctx.getClient();
  let created: KnowledgeCollection;
  if (state.connectionMode === 'live' && client) {
    created = await client.createKbCollection({
      name: cleanName,
      scope: input.scope,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      defaultTier: input.defaultTier
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return created;
    }
  } else {
    created = {
      collectionId: generateClientId('col'),
      name: cleanName,
      scope: input.scope,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      defaultTier: input.defaultTier,
      embeddingModel: 'local-default',
      embeddingDim: 384,
      createdAt: Date.now()
    };
  }

  ctx.setState((prev) => ({
    ...prev,
    kbCollections: [
      ...prev.kbCollections.filter((c) => c.collectionId !== created.collectionId),
      created
    ],
    statusBanner: `Created knowledge collection "${created.name}".`
  }));
  return created;
}

async function resolveOrCreateCollectionId(
  ctx: WorkbenchStoreContext,
  input: {
    collectionId: string;
    scope?: KnowledgeScope;
    projectId?: string;
    defaultCollectionName?: string;
    accessTier: AccessClearanceTier;
  }
): Promise<string> {
  const explicit = input.collectionId.trim();
  if (explicit) {
    return explicit;
  }
  const state = ctx.getState();
  const scope = input.scope ?? (input.projectId ? 'project' : 'global');
  const targetProjectId = scope === 'project' ? input.projectId?.trim() || undefined : undefined;
  const existingMatch = state.kbCollections.find((col) =>
    scope === 'global'
      ? col.scope === 'global'
      : col.scope === 'project' && Boolean(targetProjectId) && col.projectId === targetProjectId
  );
  if (existingMatch) {
    return existingMatch.collectionId;
  }
  const project = targetProjectId
    ? state.projects.find((p) => p.projectId === targetProjectId)
    : undefined;
  const preferZh = ctx.preferChineseLocale();
  const defaultName = project?.name
    ? preferZh
      ? `${project.name} 知识库`
      : `${project.name} Knowledge`
    : input.defaultCollectionName?.trim() ||
      (scope === 'project'
        ? preferZh
          ? '项目知识库'
          : 'Project Knowledge'
        : preferZh
          ? '全局知识库'
          : 'Global Knowledge');
  const createdCollection = await createKbCollection(ctx, {
    name: defaultName,
    scope,
    ...(targetProjectId ? { projectId: targetProjectId } : {}),
    defaultTier: input.accessTier
  });
  return createdCollection.collectionId;
}

export async function ingestKbDocument(
  ctx: WorkbenchStoreContext,
  input: IngestKbDocumentInput
): Promise<KnowledgeDocumentMeta> {
  const initialClient = ctx.getClient();
  const wasInitiallyLive = ctx.getState().connectionMode === 'live' && Boolean(initialClient);
  const resolvedCollectionId = await resolveOrCreateCollectionId(ctx, input);
  if (ctx.isDisposed() || (wasInitiallyLive && ctx.getClient() !== initialClient)) {
    throw new Error('Workbench store disposed or reconnected during knowledge ingestion.');
  }
  let ingested: KnowledgeDocumentMeta;
  let refreshedCollectionDocs: KnowledgeDocumentMeta[] | undefined;

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    ingested = await client.ingestKbDocument({
      collectionId: resolvedCollectionId,
      lineageId: input.lineageId,
      title: input.title,
      version: input.version,
      effectiveFrom: input.effectiveFrom,
      accessTier: input.accessTier,
      sourceUri: input.sourceUri,
      content: input.content,
      ...(input.changeSummary ? { changeSummary: input.changeSummary } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return ingested;
    }
    refreshedCollectionDocs = await client
      .listKbDocuments({ collectionId: resolvedCollectionId })
      .catch(() => undefined);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return ingested;
    }
  } else {
    ingested = {
      docId: generateClientId('doc'),
      collectionId: resolvedCollectionId,
      lineageId: input.lineageId,
      title: input.title,
      version: input.version,
      status: 'active',
      effectiveFrom: input.effectiveFrom,
      accessTier: input.accessTier,
      sourceUri: input.sourceUri,
      fileSha256: generateClientId('sha'),
      indexedAt: Date.now()
    };
  }

  const rawLines = input.content.replace(/\r\n/g, '\n').split('\n');
  const cachedExcerpt: KnowledgeDocumentExcerpt = {
    docId: ingested.docId,
    sectionId: 'full',
    sectionPath: ingested.title,
    lines: rawLines.map((content, idx) => ({ lineNumber: idx + 1, content }))
  };

  ctx.setState((prev) => {
    const nextDocs = refreshedCollectionDocs
      ? [
          ...prev.kbDocuments.filter((d) => d.collectionId !== resolvedCollectionId),
          ...refreshedCollectionDocs
        ]
      : [...prev.kbDocuments.filter((d) => d.docId !== ingested.docId), ingested];
    return {
      ...prev,
      kbDocuments: nextDocs,
      kbExcerpts: {
        ...prev.kbExcerpts,
        [ingested.docId]: cachedExcerpt
      },
      statusBanner: `Ingested "${ingested.title}" (${ingested.version}).`
    };
  });

  return ingested;
}

export async function ingestKbFile(
  ctx: WorkbenchStoreContext,
  input: IngestKbFileInput
): Promise<KbIngestFileRpcResult> {
  const initialClient = ctx.getClient();
  const wasInitiallyLive = ctx.getState().connectionMode === 'live' && Boolean(initialClient);
  const resolvedCollectionId = await resolveOrCreateCollectionId(ctx, input);
  if (ctx.isDisposed() || (wasInitiallyLive && ctx.getClient() !== initialClient)) {
    throw new Error('Workbench store disposed or reconnected during knowledge ingestion.');
  }
  let result: KbIngestFileRpcResult;
  let refreshedCollectionDocs: KnowledgeDocumentMeta[] | undefined;

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    result = await client.ingestKbFile({
      collectionId: resolvedCollectionId,
      ...(input.filePath ? { filePath: input.filePath } : {}),
      fileName: input.fileName,
      ...(input.contentBase64 ? { contentBase64: input.contentBase64 } : {}),
      ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
      title: input.title,
      version: input.version,
      accessTier: input.accessTier,
      effectiveFrom: input.effectiveFrom,
      lineageId: input.lineageId,
      ...(input.changeSummary ? { changeSummary: input.changeSummary } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
    refreshedCollectionDocs = await client
      .listKbDocuments({ collectionId: resolvedCollectionId })
      .catch(() => undefined);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
  } else {
    const demoDoc: KnowledgeDocumentMeta = {
      docId: generateClientId('doc'),
      collectionId: resolvedCollectionId,
      lineageId: input.lineageId,
      title: input.title,
      version: input.version,
      status: 'active',
      effectiveFrom: input.effectiveFrom,
      accessTier: input.accessTier,
      sourceUri: input.filePath || input.fileName,
      fileSha256: generateClientId('sha'),
      indexedAt: Date.now()
    };
    const textLen = input.contentText?.length ?? input.contentBase64?.length ?? 0;
    result = {
      status: 'ingested',
      doc: demoDoc,
      chunkCount: Math.max(1, Math.ceil(textLen / 1200)),
      sectionCount: 1,
      format: inferFormatFromFileName(input.fileName),
      extractedChars: textLen
    };
  }

  const ingested = result.doc;
  const maybeExcerpt: KnowledgeDocumentExcerpt | undefined =
    input.contentText !== undefined
      ? {
          docId: ingested.docId,
          sectionId: 'full',
          sectionPath: ingested.title,
          lines: input.contentText
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((content, idx) => ({ lineNumber: idx + 1, content }))
        }
      : undefined;

  ctx.setState((prev) => {
    const nextDocs = refreshedCollectionDocs
      ? [
          ...prev.kbDocuments.filter((d) => d.collectionId !== resolvedCollectionId),
          ...refreshedCollectionDocs
        ]
      : [...prev.kbDocuments.filter((d) => d.docId !== ingested.docId), ingested];
    return {
      ...prev,
      kbDocuments: nextDocs,
      ...(maybeExcerpt
        ? {
            kbExcerpts: {
              ...prev.kbExcerpts,
              [ingested.docId]: maybeExcerpt
            }
          }
        : {}),
      statusBanner: `Ingested "${ingested.title}" (${ingested.version}).`
    };
  });

  return result;
}
