import type {
  AccessClearanceTier,
  KbIngestFileRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { deriveLineageId, getDefaultCollectionName, todayIsoDate } from './helpers';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput,
  KbIngestFeedback,
  StagedKbFile
} from './types';

export interface SubmitKnowledgeIngestParams {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  ingestMode: 'new' | 'revise';
  selectedRevisionTarget: KnowledgeDocumentMeta | null;
  effectiveDocCollectionId: string;
  docTitle: string;
  docVersion: string;
  docEffectiveFrom: string;
  docChangeSummary: string;
  docTier: AccessClearanceTier;
  docSourceUri: string;
  docContent: string;
  stagedFile: StagedKbFile | null;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
}

export function formatFileIngestFeedback(
  fileName: string,
  result: KbIngestFileRpcResult,
  isZh: boolean
): KbIngestFeedback {
  if (result.warning) {
    return { tone: 'warning', text: result.warning };
  }
  const pageNote =
    result.pageCount && result.pageCount > 0
      ? isZh
        ? `（${result.pageCount} 页）`
        : ` (${result.pageCount} pages)`
      : '';
  return {
    tone: 'success',
    text: isZh
      ? `已导入「${fileName}」· 提取 ${result.extractedChars.toLocaleString()} 字符${pageNote}`
      : `Imported "${fileName}" · extracted ${result.extractedChars.toLocaleString()} chars${pageNote}`
  };
}

export async function submitKnowledgeIngest(
  params: SubmitKnowledgeIngestParams
): Promise<{ submitted: boolean; feedback: KbIngestFeedback | null }> {
  const {
    locale,
    scopeMode,
    projectId,
    ingestMode,
    selectedRevisionTarget,
    effectiveDocCollectionId,
    docTitle,
    docVersion,
    docEffectiveFrom,
    docChangeSummary,
    docTier,
    docSourceUri,
    docContent,
    stagedFile,
    onCreateCollection,
    onIngestDocument,
    onIngestFile
  } = params;

  const isZh = locale === 'zh-CN';
  const cleanTitle = docTitle.trim();
  const cleanContent = docContent.trim();
  const useFileIngest =
    Boolean(onIngestFile) &&
    stagedFile !== null &&
    (stagedFile.isEngineExtracted ||
      (!cleanContent && Boolean(stagedFile.filePath || stagedFile.contentBase64)));

  if (!cleanTitle || (!useFileIngest && !cleanContent)) {
    return { submitted: false, feedback: null };
  }

  const defaultColName = getDefaultCollectionName(scopeMode, locale);
  let targetCollectionId = effectiveDocCollectionId;
  if (!targetCollectionId && onCreateCollection) {
    const created = await onCreateCollection({
      name: defaultColName,
      scope: scopeMode,
      ...(scopeMode === 'project' && projectId ? { projectId } : {}),
      defaultTier: docTier
    });
    if (created && typeof created.collectionId === 'string' && created.collectionId.trim()) {
      targetCollectionId = created.collectionId;
    }
  }

  const effectiveDate = docEffectiveFrom.trim() || todayIsoDate();
  const resolvedLineageId =
    ingestMode === 'revise' && selectedRevisionTarget
      ? selectedRevisionTarget.lineageId
      : deriveLineageId(cleanTitle);
  const cleanChangeSummary = docChangeSummary.trim();

  if (useFileIngest && onIngestFile && stagedFile) {
    const hasInlinePayload =
      Boolean(stagedFile.contentBase64) || stagedFile.contentText !== undefined;
    const result = await onIngestFile({
      collectionId: targetCollectionId,
      ...(!hasInlinePayload && stagedFile.filePath ? { filePath: stagedFile.filePath } : {}),
      fileName: stagedFile.fileName,
      ...(stagedFile.contentBase64 ? { contentBase64: stagedFile.contentBase64 } : {}),
      ...(stagedFile.contentText !== undefined ? { contentText: stagedFile.contentText } : {}),
      lineageId: resolvedLineageId,
      title: cleanTitle,
      version: docVersion.trim() || 'v1.0',
      effectiveFrom: effectiveDate,
      accessTier: docTier,
      ...(cleanChangeSummary ? { changeSummary: cleanChangeSummary } : {}),
      scope: scopeMode,
      ...(scopeMode === 'project' && projectId ? { projectId } : {}),
      defaultCollectionName: defaultColName
    });
    return {
      submitted: true,
      feedback: result ? formatFileIngestFeedback(stagedFile.fileName, result, isZh) : null
    };
  }

  if (onIngestDocument) {
    await onIngestDocument({
      collectionId: targetCollectionId,
      lineageId: resolvedLineageId,
      title: cleanTitle,
      version: docVersion.trim() || 'v1.0',
      effectiveFrom: effectiveDate,
      accessTier: docTier,
      sourceUri: docSourceUri.trim() || `local://${cleanTitle}`,
      content: cleanContent,
      ...(cleanChangeSummary ? { changeSummary: cleanChangeSummary } : {}),
      scope: scopeMode,
      ...(scopeMode === 'project' && projectId ? { projectId } : {}),
      defaultCollectionName: defaultColName
    });
    return { submitted: true, feedback: null };
  }

  return { submitted: false, feedback: null };
}
