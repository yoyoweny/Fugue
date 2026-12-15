import { useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Books,
  CheckCircle,
  FilePlus,
  FolderPlus,
  MagnifyingGlass,
  Trash,
  UploadSimple
} from '@phosphor-icons/react';
import type {
  AccessClearanceTier,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';
import { isTauriWebView, pickAndReadTextFile } from '../services/updater-client';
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

export interface KnowledgeManagerViewProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onInspectDocument: (docId: string) => void;
  onCreateCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onDeleteDocument?: (docId: string) => Promise<void>;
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

function formatBinaryFileError(fileName: string, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    return `检测到二进制文件「${fileName}」：暂不支持直接解析 .pdf / .docx / 图片等二进制格式，请先导出为纯文本或 Markdown (.md / .txt) 后再导入。`;
  }
  return `Binary file detected ("${fileName}"): binary formats (.pdf, .docx, images) cannot be imported directly. Please export as plain text or Markdown (.md / .txt) first.`;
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
  onInspectDocument,
  onCreateCollection,
  onIngestDocument,
  onDeleteDocument
}: KnowledgeManagerViewProps) {
  const m = getMessages(locale);
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [query, setQuery] = useState('');
  const searchId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeForm, setActiveForm] = useState<'none' | 'collection' | 'document'>('none');
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Create collection draft
  const [colName, setColName] = useState('');
  const [colTier, setColTier] = useState<AccessClearanceTier>('internal');

  // Ingest document draft
  const [docCollectionId, setDocCollectionId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docVersion, setDocVersion] = useState('v1.0');
  const [docTier, setDocTier] = useState<AccessClearanceTier>('internal');
  const [docSourceUri, setDocSourceUri] = useState('');
  const [docContent, setDocContent] = useState('');
  const [loadedFileMeta, setLoadedFileMeta] = useState<{ fileName: string; chars: number } | null>(
    null
  );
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

  const handleTriggerLocalFilePick = async () => {
    if (pickingFile || formBusy) {
      return;
    }
    if (isTauriWebView()) {
      setPickingFile(true);
      try {
        const picked = await pickAndReadTextFile();
        if (!picked) {
          return;
        }
        if (picked.isBinary) {
          setLoadedFileMeta(null);
          setFormError(formatBinaryFileError(picked.fileName, locale));
          return;
        }
        setDocContent(picked.content);
        if (!docTitle.trim() || loadedFileMeta !== null) {
          setDocTitle(stripFileExtension(picked.fileName));
        }
        setDocSourceUri(picked.path || picked.fileName);
        setLoadedFileMeta({ fileName: picked.fileName, chars: picked.content.length });
        setFormError(null);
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
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (hasBinaryBytes(bytes)) {
        setLoadedFileMeta(null);
        setFormError(formatBinaryFileError(file.name, locale));
        return;
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      setDocContent(text);
      if (!docTitle.trim() || loadedFileMeta !== null) {
        setDocTitle(stripFileExtension(file.name));
      }
      setDocSourceUri(file.name);
      setLoadedFileMeta({ fileName: file.name, chars: text.length });
      setFormError(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      inputEl.value = '';
    }
  };

  const handleIngestDocumentSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onIngestDocument || formBusy) {
      return;
    }
    const cleanTitle = docTitle.trim();
    const cleanContent = docContent.trim();
    if (!cleanTitle || !cleanContent) {
      return;
    }
    setFormBusy(true);
    setFormError(null);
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
      const today = new Date().toISOString().slice(0, 10);
      await onIngestDocument({
        collectionId: targetCollectionId,
        lineageId: deriveLineageId(cleanTitle),
        title: cleanTitle,
        version: docVersion.trim() || 'v1.0',
        effectiveFrom: today,
        accessTier: docTier,
        sourceUri: docSourceUri.trim() || `local://${cleanTitle}`,
        content: cleanContent,
        scope: scopeMode,
        ...(scopeMode === 'project' && projectId ? { projectId } : {}),
        defaultCollectionName: defaultColName
      });
      setDocTitle('');
      setDocVersion('v1.0');
      setDocSourceUri('');
      setDocContent('');
      setLoadedFileMeta(null);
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

        {(onCreateCollection || onIngestDocument) && (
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
            {onIngestDocument && (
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
      {activeForm === 'document' && onIngestDocument && (
        <form
          onSubmit={(e) => void handleIngestDocumentSubmit(e)}
          className="flex flex-col gap-3 rounded-xl bg-[var(--surface-rail)] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
              {m.kb.ingestDocument}
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,.txt,.json,.yaml,.yml,.rst,.csv,.ts,.tsx,.js,.py"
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
              <span>{m.kb.importMarkdownFile}</span>
            </button>
          </div>

          {loadedFileMeta && (
            <div className="flex items-center gap-1.5 rounded-lg bg-[var(--tone-emerald-soft)] px-2.5 py-1.5 text-[12px] text-[var(--tone-emerald)]">
              <CheckCircle size={14} weight="fill" aria-hidden="true" className="shrink-0" />
              <span className="truncate">
                {locale === 'zh-CN'
                  ? `已载入 ${loadedFileMeta.fileName} · ${loadedFileMeta.chars.toLocaleString()} 字符`
                  : `Loaded ${loadedFileMeta.fileName} · ${loadedFileMeta.chars.toLocaleString()} chars`}
              </span>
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

            <div className="flex flex-col gap-1">
              <label className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                {m.kb.documentContent}
              </label>
              <textarea
                rows={5}
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                placeholder={m.kb.documentContentPlaceholder}
                className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setLoadedFileMeta(null);
                  setActiveForm('none');
                }}
                disabled={formBusy}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <button
                type="submit"
                disabled={formBusy || !docTitle.trim() || !docContent.trim()}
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
