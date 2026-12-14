import { useId, useMemo, useState } from 'react';
import type {
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';

export interface KnowledgeManagerViewProps {
  locale: EffectiveLocale;
  activeProjectId: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onBackToChat: () => void;
  onInspectDocument: (docId: string) => void;
}

export function KnowledgeManagerView({
  locale,
  activeProjectId,
  collections,
  documents,
  onBackToChat,
  onInspectDocument
}: KnowledgeManagerViewProps) {
  const m = getMessages(locale);
  const [scopeFilter, setScopeFilter] = useState<'all' | KnowledgeScope>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [query, setQuery] = useState('');
  const searchId = useId();

  const authorizedCollections = useMemo(
    () =>
      collections.filter(
        (col) => col.scope === 'global' || col.projectId === activeProjectId
      ),
    [collections, activeProjectId]
  );

  const visibleCollections = useMemo(
    () =>
      authorizedCollections.filter((col) =>
        scopeFilter === 'all' ? true : col.scope === scopeFilter
      ),
    [authorizedCollections, scopeFilter]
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
    () => new Map(authorizedCollections.map((c) => [c.collectionId, c])),
    [authorizedCollections]
  );

  return (
    <div className="fg-stage-scroll">
      <div className="fg-column-wide fg-stack-md" style={{ gap: '18px' }}>
        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
          <div className="fg-stack-sm" style={{ gap: '2px' }}>
            <h1 style={{ fontSize: '18px', fontWeight: 620 }}>{m.kb.title}</h1>
            <p className="fg-muted">{m.kb.subtitle}</p>
          </div>
          <button type="button" className="fg-btn fg-btn-sm" onClick={onBackToChat}>
            ← {m.kb.backToChat}
          </button>
        </div>

        <div className="fg-filter-row">
          <div style={{ flex: 1, minInlineSize: '220px' }}>
            <label htmlFor={searchId} className="visually-hidden">
              {m.kb.searchPlaceholder}
            </label>
            <input
              id={searchId}
              type="search"
              className="fg-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={m.kb.searchPlaceholder}
            />
          </div>

          <select
            className="fg-select"
            aria-label={m.kb.scopeAll}
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value as 'all' | KnowledgeScope)}
          >
            <option value="all">{m.kb.scopeAll}</option>
            <option value="global">{m.kb.scopeGlobal}</option>
            <option value="project">{m.kb.scopeProject}</option>
          </select>

          <select
            className="fg-select"
            aria-label={m.kb.statusAll}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | TemporalDocStatus)}
          >
            <option value="all">{m.kb.statusAll}</option>
            <option value="active">{m.kb.statusActive}</option>
            <option value="superseded">{m.kb.statusSuperseded}</option>
          </select>
        </div>

        {visibleCollections.length > 0 && (
          <section className="fg-stack-sm">
            <strong className="fg-muted">{m.kb.collectionsTitle}</strong>
            <div className="fg-row" style={{ gap: '8px' }}>
              {visibleCollections.map((col) => {
                const count = documents.filter((d) => d.collectionId === col.collectionId).length;
                return (
                  <div key={col.collectionId} className="fg-panel-card" style={{ minInlineSize: '210px', flex: '1 1 220px' }}>
                    <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: '13px' }}>{col.name}</strong>
                      <span className="fg-subtle-tag">
                        {col.scope === 'global' ? m.kb.scopeGlobal : m.kb.scopeProject}
                      </span>
                    </div>
                    <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                      <span className="fg-muted" style={{ fontSize: '12px' }}>
                        {formatAccessTier(col.defaultTier, locale)}
                      </span>
                      <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                        {count}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="fg-stack-sm">
          <strong className="fg-muted">{m.kb.timelineTitle(lineages.length)}</strong>
          {lineages.length === 0 ? (
            <div className="fg-panel-card">
              <p className="fg-muted">{m.kb.emptyResults}</p>
            </div>
          ) : (
            lineages.map(({ lineageId, revisions }) => {
              const latest = revisions[revisions.length - 1];
              const col = latest ? collectionById.get(latest.collectionId) : undefined;
              return (
                <article key={lineageId} className="fg-panel-card" style={{ padding: '14px 16px' }}>
                  <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                    <div className="fg-row">
                      <strong style={{ fontSize: '14px' }}>{latest?.title ?? lineageId}</strong>
                      {col && <span className="fg-subtle-tag">{col.name}</span>}
                    </div>
                    <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                      {m.kb.revisionsCount(revisions.length)}
                    </span>
                  </div>

                  <div className="fg-stack-sm" style={{ gap: '8px' }}>
                    {revisions.map((doc) => (
                      <div key={doc.docId} className="fg-task-item">
                        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                          <div className="fg-row" style={{ gap: '6px' }}>
                            <span
                              className="fg-subtle-tag mono"
                              data-tone={doc.status === 'active' ? 'emerald' : 'amber'}
                            >
                              {doc.version} · {doc.status === 'active' ? m.kb.statusActive : m.kb.statusSuperseded}
                            </span>
                            <span className="fg-subtle-tag">
                              {formatAccessTier(doc.accessTier, locale)}
                            </span>
                            <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                              {doc.effectiveFrom} → {doc.effectiveUntil ?? m.kb.untilPresent}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="fg-btn fg-btn-sm"
                            onClick={() => onInspectDocument(doc.docId)}
                          >
                            {m.kb.inspectSource}
                          </button>
                        </div>
                        {doc.changeSummary && (
                          <p className="fg-secondary" style={{ fontSize: '12.5px' }}>
                            {doc.changeSummary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </article>
              );
            })
          )}
        </section>
      </div>
    </div>
  );
}
