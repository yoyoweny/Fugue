import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, MagnifyingGlass, Trash } from '@phosphor-icons/react';
import type {
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  TemporalDocStatus
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../../i18n';
import { SelectMenu } from '../ui/SelectMenu';
import { filterKnowledgeDocuments, groupDocumentsByLineage } from './helpers';

export interface DocumentLibrarySectionProps {
  locale: EffectiveLocale;
  visibleCollections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onInspectDocument: (docId: string) => void;
  onDeleteDocument?: (docId: string) => Promise<void>;
  onError: (error: string | null) => void;
}

export function DocumentLibrarySection({
  locale,
  visibleCollections,
  documents,
  onInspectDocument,
  onDeleteDocument,
  onError
}: DocumentLibrarySectionProps) {
  const m = getMessages(locale);
  const searchId = useId();
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [query, setQuery] = useState('');
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const visibleCollectionIds = useMemo(
    () => new Set(visibleCollections.map((c) => c.collectionId)),
    [visibleCollections]
  );

  const collectionById = useMemo(
    () => new Map(visibleCollections.map((c) => [c.collectionId, c])),
    [visibleCollections]
  );

  const filteredDocs = useMemo(
    () => filterKnowledgeDocuments(documents, visibleCollectionIds, statusFilter, query),
    [documents, visibleCollectionIds, statusFilter, query]
  );

  const lineages = useMemo(() => groupDocumentsByLineage(filteredDocs), [filteredDocs]);

  const handleConfirmDeleteDoc = async (docId: string) => {
    if (!onDeleteDocument || deletingDocId) {
      return;
    }
    setDeletingDocId(docId);
    onError(null);
    try {
      await onDeleteDocument(docId);
      setConfirmDeleteDocId(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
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
    <div data-testid="kb-document-library-section" className="flex flex-col gap-5">
      {/* Flat Search & Status Filter */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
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

      {/* Collections Strip (flat tonal tiles, zero nested boxes) */}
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
