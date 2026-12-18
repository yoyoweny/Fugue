import { useMemo, useState } from 'react';
import { Books, CheckCircle, FilePlus, FolderPlus, WarningCircle } from '@phosphor-icons/react';
import { getMessages } from '../i18n';
import { DocumentLibrarySection } from './knowledge/DocumentLibrarySection';
import { EmbeddingConfigSection } from './knowledge/EmbeddingConfigSection';
import { FileIngestSection } from './knowledge/FileIngestSection';
import { filterVisibleCollections, selectRevisableDocuments } from './knowledge/helpers';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput,
  KbIngestFeedback,
  KnowledgeManagerViewProps
} from './knowledge/types';

export type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput,
  KnowledgeManagerViewProps
};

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
  const [activeForm, setActiveForm] = useState<'none' | 'collection' | 'document'>('none');
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [ingestFeedback, setIngestFeedback] = useState<KbIngestFeedback | null>(null);

  const visibleCollections = useMemo(
    () => filterVisibleCollections(collections, scopeMode, projectId),
    [collections, scopeMode, projectId]
  );

  const visibleCollectionIds = useMemo(
    () => new Set(visibleCollections.map((c) => c.collectionId)),
    [visibleCollections]
  );

  const revisableDocs = useMemo(
    () => selectRevisableDocuments(documents, visibleCollectionIds),
    [documents, visibleCollectionIds]
  );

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

      {/* Global Embedding Provider Configuration (flat section, zero nested boxes) */}
      {scopeMode === 'global' && (
        <EmbeddingConfigSection
          locale={locale}
          embeddingConfig={embeddingConfig}
          embeddingStatus={embeddingStatus}
          providerAccounts={providerAccounts}
          onUpdateEmbeddingConfig={onUpdateEmbeddingConfig}
        />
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

      {/* Local File Import, Drag-Drop & Inline Creation / Ingest Forms */}
      <FileIngestSection
        locale={locale}
        scopeMode={scopeMode}
        projectId={projectId}
        activeForm={activeForm}
        onActiveFormChange={setActiveForm}
        visibleCollections={visibleCollections}
        revisableDocs={revisableDocs}
        formBusy={formBusy}
        onFormBusyChange={setFormBusy}
        onFormError={setFormError}
        onIngestFeedback={setIngestFeedback}
        onCreateCollection={onCreateCollection}
        onIngestDocument={onIngestDocument}
        onIngestFile={onIngestFile}
      />

      {/* Searchable Collections & Document Version Lineages */}
      <DocumentLibrarySection
        locale={locale}
        visibleCollections={visibleCollections}
        documents={documents}
        onInspectDocument={onInspectDocument}
        onDeleteDocument={onDeleteDocument}
        onError={setFormError}
      />
    </div>
  );
}
