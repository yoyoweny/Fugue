import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, Books, MagnifyingGlass } from '@phosphor-icons/react';
import type {
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';

export interface KnowledgeManagerViewProps {
  locale: EffectiveLocale;
  scopeMode: KnowledgeScope;
  projectId?: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onInspectDocument: (docId: string) => void;
}

export function KnowledgeManagerView({
  locale,
  scopeMode,
  projectId,
  collections,
  documents,
  onInspectDocument
}: KnowledgeManagerViewProps) {
  const m = getMessages(locale);
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [query, setQuery] = useState('');
  const searchId = useId();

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

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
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

        <select
          aria-label={m.kb.statusAll}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | TemporalDocStatus)}
          className="rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
        >
          <option value="all">{m.kb.statusAll}</option>
          <option value="active">{m.kb.statusActive}</option>
          <option value="superseded">{m.kb.statusSuperseded}</option>
        </select>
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
                    {revisions.map((doc) => (
                      <div
                        key={doc.docId}
                        className="flex flex-col gap-1.5 rounded-lg bg-[var(--surface-rail)] px-3 py-2.5 transition-colors hover:bg-[var(--surface-hover)]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                                doc.status === 'active'
                                  ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                                  : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                              }`}
                            >
                              {doc.version} ·{' '}
                              {doc.status === 'active' ? m.kb.statusActive : m.kb.statusSuperseded}
                            </span>
                            <span className="rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                              {formatAccessTier(doc.accessTier, locale)}
                            </span>
                            <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                              {doc.effectiveFrom} → {doc.effectiveUntil ?? m.kb.untilPresent}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => onInspectDocument(doc.docId)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                          >
                            <span>{m.kb.inspectSource}</span>
                            <ArrowUpRight size={13} weight="regular" aria-hidden="true" />
                          </button>
                        </div>

                        {doc.changeSummary && (
                          <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                            {doc.changeSummary}
                          </p>
                        )}
                      </div>
                    ))}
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
