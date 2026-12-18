import type {
  EmbeddingProviderMode,
  KbEmbeddingActiveStatus,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  ProviderCredentialStatus,
  TemporalDocStatus
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { KbLineageGroup } from './types';

export {
  ENGINE_EXTRACTED_EXTENSIONS,
  SUPPORTED_DOC_ACCEPT_ATTR,
  SUPPORTED_DOC_EXTENSIONS,
  formatByteSize,
  formatUnsupportedBinaryError,
  getFileExtension,
  hasBinaryBytes,
  isEngineExtractedExtension,
  isSupportedDocFile,
  readBrowserFileForIngest,
  stagePickedKbFile,
  stripFileExtension,
  uint8ArrayToBase64,
  type StagedFileResult
} from './file-staging';

export function formatEmbeddingStatusBadge(
  status: KbEmbeddingActiveStatus | undefined,
  isZh: boolean
): string {
  if (!status) {
    return isZh ? '本地哈希 · 256d' : 'Local Hash · 256d';
  }
  const modeLabel =
    status.activeMode === 'openai-compat'
      ? 'OpenAI'
      : status.activeMode === 'gemini'
        ? 'Gemini'
        : isZh
          ? '本地哈希'
          : 'Local Hash';
  const modelPart =
    status.modelId && status.activeMode !== 'hash' ? ` · ${status.modelId}` : '';
  return `${modeLabel}${modelPart} · ${status.dimensions}d`;
}

export function isEmbeddingFallbackActive(
  configuredMode: EmbeddingProviderMode,
  status: KbEmbeddingActiveStatus | undefined
): boolean {
  if (!status || configuredMode === 'hash') {
    return false;
  }
  return status.activeMode === 'hash' && !status.configured;
}

export function buildEmbeddingCredentialOptions(
  providerAccounts: readonly ProviderCredentialStatus[] | undefined,
  isZh: boolean
): Array<{ value: string; label: string }> {
  const base: Array<{ value: string; label: string }> = [
    { value: '', label: isZh ? '自动匹配已配置凭证' : 'Auto-match configured key' }
  ];
  for (const acc of providerAccounts ?? []) {
    const id = (acc.providerId ?? acc.provider).trim();
    if (!id || base.some((opt) => opt.value === id)) {
      continue;
    }
    const displayName =
      id === 'openai'
        ? 'OpenAI'
        : id === 'deepseek'
          ? 'DeepSeek'
          : id === 'anthropic'
            ? 'Anthropic Claude'
            : id === 'gemini'
              ? 'Google Gemini'
              : id === 'custom'
                ? isZh
                  ? '自定义 OpenAI 兼容'
                  : 'Custom OpenAI-Compatible'
                : id;
    const statusSuffix = acc.configured ? (isZh ? '（已配置）' : ' (configured)') : '';
    base.push({ value: id, label: `${displayName}${statusSuffix}` });
  }
  return base;
}

export function deriveLineageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const base = slug || 'doc';
  return `lin-${base}-${Date.now().toString(36).slice(-4)}`;
}

export function bumpRevisionVersion(previousVersion: string): string {
  const trimmed = previousVersion.trim();
  const match = trimmed.match(/^(v?)(\d+)(?:\.(\d+))?(.*)$/i);
  if (!match) {
    return trimmed ? `${trimmed}-rev` : 'v2.0';
  }
  const prefix = match[1] ?? '';
  const major = Number.parseInt(match[2] ?? '1', 10);
  const minorRaw = match[3];
  const suffix = match[4] ?? '';
  if (minorRaw !== undefined) {
    const minor = Number.parseInt(minorRaw, 10);
    return `${prefix}${major}.${minor + 1}${suffix}`;
  }
  return `${prefix}${major + 1}${suffix}`;
}

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getDefaultCollectionName(
  scopeMode: KnowledgeScope,
  locale: EffectiveLocale
): string {
  if (scopeMode === 'project') {
    return locale === 'zh-CN' ? '项目知识库' : 'Project Knowledge';
  }
  return locale === 'zh-CN' ? '全局知识库' : 'Global Knowledge';
}

export function filterVisibleCollections(
  collections: readonly KnowledgeCollection[],
  scopeMode: KnowledgeScope,
  projectId?: string
): KnowledgeCollection[] {
  return collections.filter((col) => {
    if (scopeMode === 'global') {
      return col.scope === 'global';
    }
    return col.scope === 'project' && Boolean(projectId) && col.projectId === projectId;
  });
}

export function filterKnowledgeDocuments(
  documents: readonly KnowledgeDocumentMeta[],
  visibleCollectionIds: ReadonlySet<string>,
  statusFilter: 'all' | TemporalDocStatus,
  query: string
): KnowledgeDocumentMeta[] {
  const q = query.trim().toLowerCase();
  return documents.filter((doc) => {
    if (!visibleCollectionIds.has(doc.collectionId)) {
      return false;
    }
    if (statusFilter !== 'all' && doc.status !== statusFilter) {
      return false;
    }
    if (!q) {
      return true;
    }
    return (
      doc.title.toLowerCase().includes(q) ||
      doc.lineageId.toLowerCase().includes(q) ||
      doc.version.toLowerCase().includes(q) ||
      (doc.changeSummary?.toLowerCase().includes(q) ?? false) ||
      doc.sourceUri.toLowerCase().includes(q)
    );
  });
}

export function groupDocumentsByLineage(
  documents: readonly KnowledgeDocumentMeta[]
): KbLineageGroup[] {
  const grouped = new Map<string, KnowledgeDocumentMeta[]>();
  for (const doc of documents) {
    const list = grouped.get(doc.lineageId) ?? [];
    list.push(doc);
    grouped.set(doc.lineageId, list);
  }
  return Array.from(grouped.entries()).map(([lineageId, revs]) => ({
    lineageId,
    revisions: [...revs].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
  }));
}

export function selectRevisableDocuments(
  documents: readonly KnowledgeDocumentMeta[],
  visibleCollectionIds: ReadonlySet<string>
): KnowledgeDocumentMeta[] {
  const byLineage = new Map<string, KnowledgeDocumentMeta>();
  for (const doc of documents) {
    if (!visibleCollectionIds.has(doc.collectionId)) {
      continue;
    }
    const existing = byLineage.get(doc.lineageId);
    if (!existing) {
      byLineage.set(doc.lineageId, doc);
      continue;
    }
    const existingActive = existing.status === 'active';
    const candidateActive = doc.status === 'active';
    if (candidateActive && !existingActive) {
      byLineage.set(doc.lineageId, doc);
    } else if (
      candidateActive === existingActive &&
      doc.effectiveFrom.localeCompare(existing.effectiveFrom) >= 0
    ) {
      byLineage.set(doc.lineageId, doc);
    }
  }
  return Array.from(byLineage.values()).sort((a, b) => a.title.localeCompare(b.title));
}
