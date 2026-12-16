import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Books,
  CheckCircle,
  FilePlus,
  FolderPlus,
  MagnifyingGlass,
  Trash,
  UploadSimple,
  WarningCircle
} from '@phosphor-icons/react';
import type {
  AccessClearanceTier,
  EmbeddingProviderConfig,
  EmbeddingProviderMode,
  KbEmbeddingActiveStatus,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  ProviderCredentialStatus,
  TemporalDocStatus
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';
import { isDesktopShell, pickKbFile } from '../services/desktop-bridge';
import { SelectMenu } from './ui/SelectMenu';

export interface CreateKbCollectionInput {
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
}

export interface IngestKbDocumentInput {
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  sourceUri: string;
  content: string;
  changeSummary?: string;
  /** Optional scope hint used to auto-create a default collection when `collectionId` is empty. */
  scope?: KnowledgeScope;
  /** Optional project scope ID used when auto-creating a default project collection. */
  projectId?: string;
  /** Optional localized fallback collection name when auto-creating a default collection. */
  defaultCollectionName?: string;
}

export interface IngestKbFileInput {
  collectionId: string;
  filePath?: string;
  fileName: string;
  contentBase64?: string;
  contentText?: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  changeSummary?: string;
  scope?: KnowledgeScope;
  projectId?: string;
  defaultCollectionName?: string;
}

export interface KnowledgeManagerViewProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  embeddingConfig?: EmbeddingProviderConfig;
  embeddingStatus?: KbEmbeddingActiveStatus;
  providerAccounts?: ProviderCredentialStatus[];
  onInspectDocument: (docId: string) => void;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
  onUpdateEmbeddingConfig?: (
    params: KbUpdateEmbeddingConfigRpcParams
  ) => Promise<KbUpdateEmbeddingConfigRpcResult | void>;
  onDeleteDocument?: (docId: string) => Promise<void>;
}

const SUPPORTED_DOC_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.md',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.json',
  '.yaml',
  '.yml',
  '.rst',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.py'
]);

const DAEMON_EXTRACTED_EXTENSIONS = new Set(['.pdf', '.docx', '.html', '.htm']);

function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatEmbeddingStatusBadge(
  status: KbEmbeddingActiveStatus | undefined,
  isZh: boolean
): string {
  if (!status) {
    return isZh ? '本地哈希 · 256d' : 'Hash · 256d';
  }
  const modeLabel =
    status.activeMode === 'openai-compat'
      ? 'OpenAI'
      : status.activeMode === 'gemini'
        ? 'Gemini'
        : isZh
          ? '本地哈希'
          : 'Hash';
  return `${modeLabel} · ${status.dimensions}d`;
}

function deriveLineageId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const base = slug || 'doc';
  return `lin-${base}-${Date.now().toString(36).slice(-4)}`;
}

function bumpRevisionVersion(previousVersion: string): string {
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

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function stripFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 ? fileName.slice(0, idx) : fileName;
}

function hasBinaryBytes(bytes: Uint8Array): boolean {
  const probeLen = Math.min(bytes.byteLength, 8_192);
  for (let i = 0; i < probeLen; i += 1) {
    if (bytes[i] === 0) {
      return true;
    }
  }
  return false;
}

function formatUnsupportedBinaryError(fileName: string, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    return `暂不支持解析「${fileName}」：目前支持 .pdf、.docx、.md、.txt、.html、.json、.csv、.yaml 文档格式。`;
  }
  return `Unsupported binary format ("${fileName}"): supported formats are .pdf, .docx, .md, .txt, .html, .json, .csv, and .yaml.`;
}

function getDefaultCollectionName(scopeMode: KnowledgeScope, locale: EffectiveLocale): string {
  if (scopeMode === 'project') {
    return locale === 'zh-CN' ? '项目知识库' : 'Project Knowledge';
  }
  return locale === 'zh-CN' ? '全局知识库' : 'Global Knowledge';
}

export function KnowledgeManagerView({
  locale,
  scopeMode,
  projectId,
  collections,
  documents,
  embeddingConfig,
  embeddingStatus,
  providerAccounts,
  onInspectDocument,
  onCreateCollection,
  onIngestDocument,
  onIngestFile,
  onUpdateEmbeddingConfig,
  onDeleteDocument
}: KnowledgeManagerViewProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [query, setQuery] = useState('');
  const searchId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeForm, setActiveForm] = useState<'none' | 'collection' | 'document'>('none');
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [ingestFeedback, setIngestFeedback] = useState<{
    tone: 'success' | 'warning';
    text: string;
  } | null>(null);

  // Embedding provider configuration state (Global KB only)
  const [embedMode, setEmbedMode] = useState<EmbeddingProviderMode>(
    embeddingConfig?.mode ?? 'auto'
  );
  const [embedBaseUrl, setEmbedBaseUrl] = useState(embeddingConfig?.baseUrl ?? '');
  const [embedModel, setEmbedModel] = useState(embeddingConfig?.model ?? '');
  const [embedCredentialId, setEmbedCredentialId] = useState(
    embeddingConfig?.credentialProviderId ?? ''
  );
  const [embedSaving, setEmbedSaving] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [embedSaved, setEmbedSaved] = useState(false);

  useEffect(() => {
    setEmbedMode(embeddingConfig?.mode ?? 'auto');
    setEmbedBaseUrl(embeddingConfig?.baseUrl ?? '');
    setEmbedModel(embeddingConfig?.model ?? '');
    setEmbedCredentialId(embeddingConfig?.credentialProviderId ?? '');
  }, [
    embeddingConfig?.mode,
    embeddingConfig?.baseUrl,
    embeddingConfig?.model,
    embeddingConfig?.credentialProviderId
  ]);

  // Create collection draft
  const [colName, setColName] = useState('');
  const [colTier, setColTier] = useState<AccessClearanceTier>('internal');

  // Ingest document draft
  const [ingestMode, setIngestMode] = useState<'new' | 'revise'>('new');
  const [targetLineageId, setTargetLineageId] = useState('');
  const [docCollectionId, setDocCollectionId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docVersion, setDocVersion] = useState('v1.0');
  const [docEffectiveFrom, setDocEffectiveFrom] = useState(() => todayIsoDate());
  const [docChangeSummary, setDocChangeSummary] = useState('');
  const [docTier, setDocTier] = useState<AccessClearanceTier>('internal');
  const [docSourceUri, setDocSourceUri] = useState('');
  const [docContent, setDocContent] = useState('');
  const [stagedFile, setStagedFile] = useState<{
    fileName: string;
    filePath?: string;
    contentBase64?: string;
    contentText?: string;
    sizeBytes: number;
    isDaemonExtracted: boolean;
  } | null>(null);
  const [loadedFileMeta, setLoadedFileMeta] = useState<{
    fileName: string;
    chars?: number;
    sizeBytes?: number;
    daemonExtracted?: boolean;
  } | null>(null);
  const [pickingFile, setPickingFile] = useState(false);

  // Document delete 2-step confirmation
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const visibleCollections = useMemo(
    () =>
      collections.filter((col) => {
        if (scopeMode === 'global') {
          return col.scope === 'global';
        }
        return col.scope === 'project' && Boolean(projectId) && col.projectId === projectId;
      }),
    [collections, scopeMode, projectId]
  );

  const visibleCollectionIds = useMemo(
    () => new Set(visibleCollections.map((c) => c.collectionId)),
    [visibleCollections]
  );

  const effectiveDocCollectionId =
    visibleCollections.find((c) => c.collectionId === docCollectionId)?.collectionId ??
    visibleCollections[0]?.collectionId ??
    '';

  const filteredDocs = useMemo(() => {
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
  }, [documents, visibleCollectionIds, statusFilter, query]);

  const lineages = useMemo(() => {
    const grouped = new Map<string, KnowledgeDocumentMeta[]>();
    for (const doc of filteredDocs) {
      const list = grouped.get(doc.lineageId) ?? [];
      list.push(doc);
      grouped.set(doc.lineageId, list);
    }
    return Array.from(grouped.entries()).map(([lineageId, revs]) => ({
      lineageId,
      revisions: [...revs].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    }));
  }, [filteredDocs]);

  const collectionById = useMemo(
    () => new Map(visibleCollections.map((c) => [c.collectionId, c])),
    [visibleCollections]
  );

  // Latest active (or latest available) revision per lineage within the current scope for revision mode (P1-18).
  const revisableDocs = useMemo(() => {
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
  }, [documents, visibleCollectionIds]);

  const selectedRevisionTarget = useMemo(
    () => revisableDocs.find((doc) => doc.lineageId === targetLineageId) ?? null,
    [revisableDocs, targetLineageId]
  );

  const applyRevisionTarget = (target: KnowledgeDocumentMeta | null) => {
    if (!target) {
      setTargetLineageId('');
      return;
    }
    setTargetLineageId(target.lineageId);
    setDocCollectionId(target.collectionId);
    setDocTier(target.accessTier);
    setDocTitle(target.title);
    setDocVersion(bumpRevisionVersion(target.version));
  };

  const resetDocumentForm = () => {
    setIngestMode('new');
    setTargetLineageId('');
    setDocTitle('');
    setDocVersion('v1.0');
    setDocEffectiveFrom(todayIsoDate());
    setDocChangeSummary('');
    setDocSourceUri('');
    setDocContent('');
    setStagedFile(null);
    setLoadedFileMeta(null);
  };

  const tierOptions: readonly { value: AccessClearanceTier; label: string }[] = [
    { value: 'public', label: formatAccessTier('public', locale) },
    { value: 'internal', label: formatAccessTier('internal', locale) },
    { value: 'confidential', label: formatAccessTier('confidential', locale) }
  ];

  const handleCreateCollectionSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onCreateCollection || formBusy) {
      return;
    }
    const cleanName = colName.trim();
    if (!cleanName) {
      return;
    }
    setFormBusy(true);
    setFormError(null);
    try {
      await onCreateCollection({
        name: cleanName,
        scope: scopeMode,
        ...(scopeMode === 'project' && projectId ? { projectId } : {}),
        defaultTier: colTier
      });
      setColName('');
      setActiveForm('none');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setFormBusy(false);
    }
  };

  const embedDirty =
    embedMode !== (embeddingConfig?.mode ?? 'auto') ||
    embedBaseUrl.trim() !== (embeddingConfig?.baseUrl ?? '').trim() ||
    embedModel.trim() !== (embeddingConfig?.model ?? '').trim() ||
    embedCredentialId.trim() !== (embeddingConfig?.credentialProviderId ?? '').trim();

  const embedCredentialOptions = useMemo(() => {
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
      const statusSuffix = acc.configured
        ? isZh
          ? '（已配置）'
          : ' (configured)'
        : '';
      base.push({
        value: id,
        label: `${displayName}${statusSuffix}`
      });
    }
    return base;
  }, [providerAccounts, isZh]);

  const handleSaveEmbeddingConfig = async () => {
    if (!onUpdateEmbeddingConfig || embedSaving || !embedDirty) {
      return;
    }
    setEmbedSaving(true);
    setEmbedError(null);
    setEmbedSaved(false);
    try {
      const needsRemoteFields = embedMode === 'openai-compat' || embedMode === 'gemini';
      await onUpdateEmbeddingConfig({
        mode: embedMode,
        baseUrl: needsRemoteFields ? embedBaseUrl.trim() || null : null,
        model: needsRemoteFields ? embedModel.trim() || null : null,
        credentialProviderId: needsRemoteFields ? embedCredentialId.trim() || null : null
      });
      setEmbedSaved(true);
    } catch (err) {
      setEmbedError(err instanceof Error ? err.message : String(err));
    } finally {
      setEmbedSaving(false);
    }
  };

  const handleTriggerLocalFilePick = async () => {
    if (pickingFile || formBusy) {
      return;
    }
    if (isDesktopShell()) {
      setPickingFile(true);
      try {
        const picked = await pickKbFile();
        if (!picked) {
          return;
        }
        const ext = getFileExtension(picked.fileName);
        const hasBase64Only = Boolean(picked.contentBase64) && picked.content === undefined;
        const isDaemonExtracted =
          picked.isBinary || DAEMON_EXTRACTED_EXTENSIONS.has(ext) || hasBase64Only;
        if (picked.isBinary && !DAEMON_EXTRACTED_EXTENSIONS.has(ext)) {
          setStagedFile(null);
          setLoadedFileMeta(null);
          setFormError(formatUnsupportedBinaryError(picked.fileName, locale));
          return;
        }
        if (isDaemonExtracted) {
          setStagedFile({
            fileName: picked.fileName,
            ...(picked.path ? { filePath: picked.path } : {}),
            ...(picked.contentBase64 ? { contentBase64: picked.contentBase64 } : {}),
            ...(picked.content !== undefined ? { contentText: picked.content } : {}),
            sizeBytes: picked.sizeBytes,
            isDaemonExtracted: true
          });
          setDocContent('');
          setLoadedFileMeta({
            fileName: picked.fileName,
            sizeBytes: picked.sizeBytes,
            daemonExtracted: true
          });
        } else {
          const text = picked.content ?? '';
          setStagedFile({
            fileName: picked.fileName,
            ...(picked.path ? { filePath: picked.path } : {}),
            contentText: text,
            sizeBytes: picked.sizeBytes,
            isDaemonExtracted: false
          });
          setDocContent(text);
          setLoadedFileMeta({
            fileName: picked.fileName,
            chars: text.length,
            sizeBytes: picked.sizeBytes,
            daemonExtracted: false
          });
        }
        if (ingestMode !== 'revise' && (!docTitle.trim() || loadedFileMeta !== null)) {
          setDocTitle(stripFileExtension(picked.fileName));
        }
        setDocSourceUri(picked.path || picked.fileName);
        setFormError(null);
        setIngestFeedback(null);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : String(err));
      } finally {
        setPickingFile(false);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleImportLocalFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    if (!file) {
      return;
    }
    try {
      const ext = getFileExtension(file.name);
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const looksBinary = hasBinaryBytes(bytes);

      if (looksBinary && !DAEMON_EXTRACTED_EXTENSIONS.has(ext)) {
        setStagedFile(null);
        setLoadedFileMeta(null);
        setFormError(formatUnsupportedBinaryError(file.name, locale));
        return;
      }

      if (DAEMON_EXTRACTED_EXTENSIONS.has(ext) || looksBinary) {
        setStagedFile({
          fileName: file.name,
          contentBase64: uint8ArrayToBase64(bytes),
          sizeBytes: bytes.byteLength,
          isDaemonExtracted: true
        });
        setDocContent('');
        setLoadedFileMeta({
          fileName: file.name,
          sizeBytes: bytes.byteLength,
          daemonExtracted: true
        });
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        setStagedFile(
          SUPPORTED_DOC_EXTENSIONS.has(ext)
            ? {
                fileName: file.name,
                contentText: text,
                sizeBytes: bytes.byteLength,
                isDaemonExtracted: false
              }
            : null
        );
        setDocContent(text);
        setLoadedFileMeta({
          fileName: file.name,
          chars: text.length,
          sizeBytes: bytes.byteLength,
          daemonExtracted: false
        });
      }

      if (ingestMode !== 'revise' && (!docTitle.trim() || loadedFileMeta !== null)) {
        setDocTitle(stripFileExtension(file.name));
      }
      setDocSourceUri(file.name);
      setFormError(null);
      setIngestFeedback(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      inputEl.value = '';
    }
  };

  const handleIngestDocumentSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if ((!onIngestDocument && !onIngestFile) || formBusy) {
      return;
    }
    const cleanTitle = docTitle.trim();
    const cleanContent = docContent.trim();
    const useFileIngest =
      Boolean(onIngestFile) &&
      stagedFile !== null &&
      (stagedFile.isDaemonExtracted || (!cleanContent && Boolean(stagedFile.filePath || stagedFile.contentBase64)));

    if (!cleanTitle || (!useFileIngest && !cleanContent)) {
      return;
    }
    setFormBusy(true);
    setFormError(null);
    setIngestFeedback(null);
    try {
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
        // SEC-03: prefer trusted main-process bytes (`contentBase64` / `contentText`) over raw `filePath`
        // so user-selected files outside registered project roots never fail daemon path sandboxing.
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
        if (result) {
          if (result.warning) {
            setIngestFeedback({ tone: 'warning', text: result.warning });
          } else {
            const pageNote =
              result.pageCount && result.pageCount > 0
                ? isZh
                  ? `（${result.pageCount} 页）`
                  : ` (${result.pageCount} pages)`
                : '';
            setIngestFeedback({
              tone: 'success',
              text: isZh
                ? `已导入「${stagedFile.fileName}」· 提取 ${result.extractedChars.toLocaleString()} 字符${pageNote}`
                : `Imported "${stagedFile.fileName}" · extracted ${result.extractedChars.toLocaleString()} chars${pageNote}`
            });
          }
        }
      } else if (onIngestDocument) {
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
      }
      resetDocumentForm();
      setActiveForm('none');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setFormBusy(false);
    }
  };

  const handleConfirmDeleteDoc = async (docId: string) => {
    if (!onDeleteDocument || deletingDocId) {
      return;
    }
    setDeletingDocId(docId);
    setFormError(null);
    try {
      await onDeleteDocument(docId);
      setConfirmDeleteDocId(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingDocId(null);
    }
  };

  const formatDocStatusBadge = (status: TemporalDocStatus) => {
    if (status === 'active') {
      return {
        label: m.kb.statusActive,
        className: 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
      };
    }
    if (status === 'archived') {
      return {
        label: m.kb.archivedStatus,
        className: 'bg-[var(--surface-field)] text-[var(--ink-muted)]'
      };
    }
    return {
      label: m.kb.statusSuperseded,
      className: 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
    };
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header + Management Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Books size={15} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
              {scopeMode === 'global' ? m.kb.globalTitle : m.kb.projectTitle}
            </h3>
          </div>
          <p className="text-[12.5px] text-[var(--ink-muted)]">
            {scopeMode === 'global' ? m.kb.globalSubtitle : m.kb.projectSubtitle}
          </p>
        </div>

        {(onCreateCollection || onIngestDocument || onIngestFile) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {onCreateCollection && (
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setActiveForm((prev) => (prev === 'collection' ? 'none' : 'collection'));
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  activeForm === 'collection'
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'bg-[var(--surface-field)] text-[var(--ink-primary)] hover:bg-[var(--surface-active)]'
                }`}
              >
                <FolderPlus size={14} weight="regular" aria-hidden="true" />
                <span>{m.kb.createCollection}</span>
              </button>
            )}
            {(onIngestDocument || onIngestFile) && (
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  const firstCol = visibleCollections[0];
                  if (firstCol) {
                    setDocCollectionId((prev) => prev || firstCol.collectionId);
                    setDocTier(firstCol.defaultTier);
                  }
                  setActiveForm((prev) => (prev === 'document' ? 'none' : 'document'));
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                <FilePlus size={14} weight="regular" aria-hidden="true" />
                <span>{m.kb.ingestDocument}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Flat Embedding Model Configuration Section (Global KB only — zero nested cards) */}
      {scopeMode === 'global' && onUpdateEmbeddingConfig && (
        <section
          data-testid="kb-embedding-section"
          className="flex flex-col gap-3 border-b border-[var(--edge-whisper)] pb-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                {isZh ? '向量索引模型' : 'Embedding Model'}
              </span>
              <span
                data-testid="kb-embedding-status-pill"
                className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
              >
                {formatEmbeddingStatusBadge(embeddingStatus, isZh)}
              </span>
            </div>

            <button
              type="button"
              disabled={!embedDirty || embedSaving}
              onClick={() => void handleSaveEmbeddingConfig()}
              className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {embedSaving ? m.common.saving : isZh ? '保存配置' : 'Save'}
            </button>
          </div>

          <div
            role="radiogroup"
            aria-label={isZh ? '向量索引模型模式' : 'Embedding provider mode'}
            className="inline-flex w-fit flex-wrap items-center gap-0.5 rounded-lg bg-[var(--surface-field)] p-0.5"
          >
            {(
              [
                { value: 'auto', label: isZh ? '自动' : 'Auto' },
                { value: 'openai-compat', label: isZh ? 'OpenAI 兼容' : 'OpenAI Compat' },
                { value: 'gemini', label: 'Google Gemini' },
                { value: 'hash', label: isZh ? '本地哈希' : 'Local Hash' }
              ] as const
            ).map((opt) => {
              const active = embedMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setEmbedMode(opt.value);
                    setEmbedSaved(false);
                    setEmbedError(null);
                  }}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {(embedMode === 'openai-compat' || embedMode === 'gemini') && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  Base URL
                </label>
                <input
                  type="url"
                  value={embedBaseUrl}
                  onChange={(e) => {
                    setEmbedBaseUrl(e.target.value);
                    setEmbedSaved(false);
                  }}
                  placeholder={
                    embedMode === 'gemini'
                      ? 'https://generativelanguage.googleapis.com/v1beta'
                      : 'https://api.openai.com/v1'
                  }
                  className="w-full rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {isZh ? '模型 ID' : 'Model ID'}
                </label>
                <input
                  type="text"
                  value={embedModel}
                  onChange={(e) => {
                    setEmbedModel(e.target.value);
                    setEmbedSaved(false);
                  }}
                  placeholder={
                    embedMode === 'gemini' ? 'text-embedding-004' : 'text-embedding-3-small'
                  }
                  className="w-full rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {isZh ? '复用已有 Provider 凭证' : 'Provider Credential'}
                </span>
                <SelectMenu
                  ariaLabel={isZh ? '复用已有 Provider 凭证' : 'Provider Credential'}
                  value={embedCredentialId}
                  options={embedCredentialOptions}
                  onChange={(val) => {
                    setEmbedCredentialId(val);
                    setEmbedSaved(false);
                  }}
                />
              </div>
            </div>
          )}

          <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
            {embedError ? (
              <span className="text-[var(--tone-rose)]">{embedError}</span>
            ) : embedSaved ? (
              <span className="text-[var(--tone-emerald)]">
                {isZh
                  ? '向量索引配置已实时生效，后续导入与检索将使用新引擎。'
                  : 'Embedding configuration applied live for upcoming ingests and searches.'}
              </span>
            ) : embeddingStatus?.detail ? (
              embeddingStatus.detail
            ) : embedMode === 'hash' ? (
              isZh
                ? '本地零依赖轻量哈希向量（256 维），与 FTS5 词法索引共同运行且无需网络。'
                : 'Zero-dependency local 256-dim hash vectors paired with SQLite FTS5 offline.'
            ) : (
              isZh
                ? '自动模式优先复用已配置的 OpenAI / Gemini 凭证执行语义向量化，未配置时平滑回退至本地哈希。'
                : 'Auto mode reuses configured OpenAI or Gemini credentials for semantic vectors, falling back cleanly to local hash.'
            )}
          </p>
        </section>
      )}

      {ingestFeedback && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-lg px-3 py-2 text-[12.5px] ${
            ingestFeedback.tone === 'warning'
              ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
              : 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
          }`}
        >
          {ingestFeedback.tone === 'warning' ? (
            <WarningCircle size={15} weight="fill" aria-hidden="true" className="shrink-0" />
          ) : (
            <CheckCircle size={15} weight="fill" aria-hidden="true" className="shrink-0" />
          )}
          <span>{ingestFeedback.text}</span>
        </div>
      )}

      {formError && (
        <div
          role="alert"
          className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12.5px] text-[var(--tone-rose)]"
        >
          {formError}
        </div>
      )}

      {/* Inline Create Collection Form */}
      {activeForm === 'collection' && onCreateCollection && (
        <form
          onSubmit={(e) => void handleCreateCollectionSubmit(e)}
          className="flex flex-col gap-3 rounded-xl bg-[var(--surface-rail)] p-4"
        >
          <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {m.kb.createCollection}
          </span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                {m.kb.collectionName}
              </label>
              <input
                type="text"
                value={colName}
                onChange={(e) => setColName(e.target.value)}
                placeholder={m.kb.collectionNamePlaceholder}
                autoFocus
                className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                {m.kb.collectionTierLabel}
              </span>
              <SelectMenu
                ariaLabel={m.kb.collectionTierLabel}
                value={colTier}
                options={tierOptions}
                onChange={setColTier}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveForm('none')}
              disabled={formBusy}
              className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              {m.common.cancel}
            </button>
            <button
              type="submit"
              disabled={formBusy || !colName.trim()}
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {formBusy ? m.common.saving : m.common.save}
            </button>
          </div>
        </form>
      )}

      {/* Inline Ingest Document Form */}
      {activeForm === 'document' && (onIngestDocument || onIngestFile) && (
        <form
          onSubmit={(e) => void handleIngestDocumentSubmit(e)}
          className="flex flex-col gap-3 rounded-xl bg-[var(--surface-rail)] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="radiogroup"
                aria-label={m.kb.ingestDocument}
                className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-field)] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={ingestMode === 'new'}
                  data-testid="kb-mode-new"
                  onClick={() => {
                    setIngestMode('new');
                    setTargetLineageId('');
                    setDocVersion('v1.0');
                  }}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                    ingestMode === 'new'
                      ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {m.kb.ingestModeNew}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={ingestMode === 'revise'}
                  data-testid="kb-mode-revise"
                  disabled={revisableDocs.length === 0}
                  onClick={() => {
                    setIngestMode('revise');
                    const initialTarget = selectedRevisionTarget ?? revisableDocs[0] ?? null;
                    if (initialTarget) {
                      applyRevisionTarget(initialTarget);
                    }
                  }}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                    ingestMode === 'revise'
                      ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {m.kb.ingestModeRevise}
                </button>
              </div>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                .pdf · .docx · .md · .txt · .html
              </span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.json,.yaml,.yml,.rst,.csv,.ts,.tsx,.js,.py"
              onChange={(e) => void handleImportLocalFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={pickingFile || formBusy}
              onClick={() => void handleTriggerLocalFilePick()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <UploadSimple size={13} weight="regular" aria-hidden="true" />
              <span>{isZh ? '导入本地文件' : 'Import local file'}</span>
            </button>
          </div>

          {ingestMode === 'revise' && (
            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                {m.kb.selectTargetDocLabel}
              </span>
              {revisableDocs.length > 0 ? (
                <SelectMenu
                  ariaLabel={m.kb.selectTargetDocLabel}
                  value={selectedRevisionTarget?.lineageId ?? ''}
                  options={revisableDocs.map((doc) => ({
                    value: doc.lineageId,
                    label: `${doc.title} (${doc.version})`
                  }))}
                  onChange={(nextLineageId) => {
                    const found = revisableDocs.find((d) => d.lineageId === nextLineageId) ?? null;
                    applyRevisionTarget(found);
                  }}
                />
              ) : (
                <p className="text-[12px] text-[var(--ink-muted)]">{m.kb.noExistingDocsToRevise}</p>
              )}
            </div>
          )}

          {loadedFileMeta && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--tone-emerald-soft)] px-2.5 py-1.5 text-[12px] text-[var(--tone-emerald)]">
              <div className="flex min-w-0 items-center gap-1.5">
                <CheckCircle size={14} weight="fill" aria-hidden="true" className="shrink-0" />
                <span className="truncate">
                  {loadedFileMeta.daemonExtracted
                    ? isZh
                      ? `已选择 ${loadedFileMeta.fileName} (${formatByteSize(loadedFileMeta.sizeBytes ?? 0)}) · 提交后由后台自动提取正文`
                      : `Selected ${loadedFileMeta.fileName} (${formatByteSize(loadedFileMeta.sizeBytes ?? 0)}) · daemon will extract text`
                    : isZh
                      ? `已载入 ${loadedFileMeta.fileName} · ${(loadedFileMeta.chars ?? 0).toLocaleString()} 字符`
                      : `Loaded ${loadedFileMeta.fileName} · ${(loadedFileMeta.chars ?? 0).toLocaleString()} chars`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStagedFile(null);
                  setLoadedFileMeta(null);
                }}
                className="shrink-0 text-[11px] underline opacity-85 hover:opacity-100 cursor-pointer"
              >
                {isZh ? '清除' : 'Clear'}
              </button>
            </div>
          )}

          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.documentCollectionLabel}
                </span>
                {visibleCollections.length > 0 ? (
                  <SelectMenu
                    ariaLabel={m.kb.documentCollectionLabel}
                    value={effectiveDocCollectionId}
                    options={visibleCollections.map((col) => ({
                      value: col.collectionId,
                      label: col.name
                    }))}
                    onChange={(nextId) => {
                      setDocCollectionId(nextId);
                      const col = collectionById.get(nextId);
                      if (col) {
                        setDocTier(col.defaultTier);
                      }
                    }}
                  />
                ) : (
                  <div className="flex h-8 items-center rounded-lg bg-[var(--surface-field)] px-3 text-[12px] text-[var(--ink-muted)]">
                    {locale === 'zh-CN'
                      ? `自动创建「${getDefaultCollectionName(scopeMode, locale)}」`
                      : `Auto-creates "${getDefaultCollectionName(scopeMode, locale)}"`}
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.collectionTierLabel}
                </span>
                <SelectMenu
                  ariaLabel={m.kb.collectionTierLabel}
                  value={docTier}
                  options={tierOptions}
                  onChange={setDocTier}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.documentTitle}
                </label>
                <input
                  type="text"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder={m.kb.documentTitlePlaceholder}
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.documentVersionLabel}
                </label>
                <input
                  type="text"
                  value={docVersion}
                  onChange={(e) => setDocVersion(e.target.value)}
                  placeholder="v1.0"
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[164px_minmax(0,1fr)]">
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.effectiveFromLabel}
                </label>
                <input
                  type="date"
                  value={docEffectiveFrom}
                  onChange={(e) => setDocEffectiveFrom(e.target.value)}
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 font-mono text-[12px] text-[var(--ink-primary)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.changeSummaryLabel}
                </label>
                <input
                  type="text"
                  value={docChangeSummary}
                  onChange={(e) => setDocChangeSummary(e.target.value)}
                  placeholder={m.kb.changeSummaryPlaceholder}
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>
            </div>

            {!stagedFile?.isDaemonExtracted && (
              <div className="flex flex-col gap-1">
                <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  {m.kb.documentContent}
                </label>
                <textarea
                  rows={5}
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  placeholder={
                    isZh
                      ? '粘贴文档内容，或点击右上角按钮导入本地文件（支持 .pdf / .docx / .md / .txt / .html）…'
                      : 'Paste document content, or click "Import local file" above (.pdf / .docx / .md / .txt / .html)…'
                  }
                  className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  resetDocumentForm();
                  setActiveForm('none');
                }}
                disabled={formBusy}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <button
                type="submit"
                disabled={
                  formBusy ||
                  !docTitle.trim() ||
                  (ingestMode === 'revise' && !selectedRevisionTarget) ||
                  (!docContent.trim() && !stagedFile?.isDaemonExtracted)
                }
                className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {formBusy ? m.common.saving : m.kb.ingestDocument}
              </button>
            </div>
          </>
        </form>
      )}

      {/* Flat Search & Status Filter */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <MagnifyingGlass
            size={14}
            weight="regular"
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-muted)]"
          />
          <label htmlFor={searchId} className="sr-only">
            {m.kb.searchPlaceholder}
          </label>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m.kb.searchPlaceholder}
            className="w-full rounded-lg bg-[var(--surface-field)] py-2 pl-8 pr-3 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
          />
        </div>

        <SelectMenu
          ariaLabel={m.kb.statusAll}
          value={statusFilter}
          options={[
            { value: 'all' as const, label: m.kb.statusAll },
            { value: 'active' as const, label: m.kb.statusActive },
            { value: 'superseded' as const, label: m.kb.statusSuperseded },
            { value: 'archived' as const, label: m.kb.archivedStatus }
          ]}
          onChange={setStatusFilter}
          compact
        />
      </div>

      {/* Authorized Collections Strip (flat tonal tiles, zero nested boxes) */}
      {visibleCollections.length > 0 && (
        <section className="flex flex-col gap-2">
          <span className="text-[12px] font-medium text-[var(--ink-muted)]">
            {m.kb.collectionsTitle}
          </span>
          <div className="flex flex-wrap gap-2">
            {visibleCollections.map((col) => {
              const count = documents.filter((d) => d.collectionId === col.collectionId).length;
              return (
                <div
                  key={col.collectionId}
                  className="flex min-w-[190px] flex-1 flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {col.name}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">{count}</span>
                  </div>
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    {formatAccessTier(col.defaultTier, locale)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="h-px bg-[var(--edge-whisper)]" />

      {/* Document Version Lineage Timeline */}
      <section className="flex flex-col gap-4">
        <span className="text-[12px] font-medium text-[var(--ink-muted)]">
          {m.kb.timelineTitle(lineages.length)}
        </span>

        {lineages.length === 0 ? (
          <p className="py-2 text-[12.5px] text-[var(--ink-muted)]">{m.kb.emptyResults}</p>
        ) : (
          <div className="flex flex-col gap-5">
            {lineages.map(({ lineageId, revisions }, idx) => {
              const latest = revisions[revisions.length - 1];
              const col = latest ? collectionById.get(latest.collectionId) : undefined;
              return (
                <div key={lineageId} className="flex flex-col gap-2.5">
                  {idx > 0 && <div className="mb-1 h-px bg-[var(--edge-whisper)]" />}
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                        {latest?.title ?? lineageId}
                      </strong>
                      {col && (
                        <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                          {col.name}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                      {m.kb.revisionsCount(revisions.length)}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1">
                    {revisions.map((doc) => {
                      const statusBadge = formatDocStatusBadge(doc.status);
                      const isConfirming = confirmDeleteDocId === doc.docId;
                      const isDeleting = deletingDocId === doc.docId;
                      return (
                        <div
                          key={doc.docId}
                          className="flex flex-col gap-1.5 rounded-lg bg-[var(--surface-rail)] px-3 py-2.5 transition-colors hover:bg-[var(--surface-hover)]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${statusBadge.className}`}
                              >
                                {doc.version} · {statusBadge.label}
                              </span>
                              <span className="rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                                {formatAccessTier(doc.accessTier, locale)}
                              </span>
                              <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                                {doc.effectiveFrom} → {doc.effectiveUntil ?? m.kb.untilPresent}
                              </span>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onInspectDocument(doc.docId)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                              >
                                <span>{m.kb.inspectSource}</span>
                                <ArrowUpRight size={13} weight="regular" aria-hidden="true" />
                              </button>

                              {onDeleteDocument &&
                                (isConfirming ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => void handleConfirmDeleteDoc(doc.docId)}
                                      className="rounded-md bg-[var(--tone-rose-soft)] px-2 py-1 text-[11.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                                    >
                                      {m.kb.deleteDocumentConfirm}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => setConfirmDeleteDocId(null)}
                                      className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] transition cursor-pointer"
                                    >
                                      {m.common.cancel}
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    aria-label={m.kb.deleteDocument}
                                    title={m.kb.deleteDocument}
                                    onClick={() => setConfirmDeleteDocId(doc.docId)}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-field)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                                  >
                                    <Trash size={13} weight="regular" aria-hidden="true" />
                                  </button>
                                ))}
                            </div>
                          </div>

                          {doc.changeSummary && (
                            <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                              {doc.changeSummary}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
