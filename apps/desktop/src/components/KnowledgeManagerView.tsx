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
    <div className="fg-stack-md">
      <div className="fg-stack-sm" style={{ gap: '2px' }}>
        <strong style={{ fontSize: '14px' }}>
          {scopeMode === 'global' ? m.kb.globalTitle : m.kb.projectTitle}
        </strong>
        <span className="fg-muted">
          {scopeMode === 'global' ? m.kb.globalSubtitle : m.kb.projectSubtitle}
        </span>
      </div>

      <div className="fg-filter-row">
        <div style={{ flex: 1, minInlineSize: '200px' }}>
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
        <div className="fg-row" style={{ gap: '8px' }}>
          {visibleCollections.map((col) => {
            const count = documents.filter((d) => d.collectionId === col.collectionId).length;
            return (
              <div
                key={col.collectionId}
                className="fg-panel-card"
                style={{ minInlineSize: '190px', flex: '1 1 200px', gap: '4px' }}
              >
                <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: '12.5px' }}>{col.name}</strong>
                  <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                    {count}
                  </span>
                </div>
                <span className="fg-muted" style={{ fontSize: '11.5px' }}>
                  {formatAccessTier(col.defaultTier, locale)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="fg-stack-sm">
        <strong className="fg-muted" style={{ fontSize: '12px' }}>
          {m.kb.timelineTitle(lineages.length)}
        </strong>

        {lineages.length === 0 ? (
          <div className="fg-panel-card">
            <p className="fg-muted">{m.kb.emptyResults}</p>
          </div>
        ) : (
          lineages.map(({ lineageId, revisions }) => {
            const latest = revisions[revisions.length - 1];
            const col = latest ? collectionById.get(latest.collectionId) : undefined;
            return (
              <article key={lineageId} className="fg-panel-card">
                <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                  <div className="fg-row" style={{ gap: '6px' }}>
                    <strong style={{ fontSize: '13.5px' }}>{latest?.title ?? lineageId}</strong>
                    {col && <span className="fg-subtle-tag">{col.name}</span>}
                  </div>
                  <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                    {m.kb.revisionsCount(revisions.length)}
                  </span>
                </div>

                <div className="fg-stack-sm" style={{ gap: '6px' }}>
                  {revisions.map((doc) => (
                    <div key={doc.docId} className="fg-task-item">
                      <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                        <div className="fg-row" style={{ gap: '6px' }}>
                          <span
                            className="fg-subtle-tag mono"
                            data-tone={doc.status === 'active' ? 'emerald' : 'amber'}
                          >
                            {doc.version} ·{' '}
                            {doc.status === 'active' ? m.kb.statusActive : m.kb.statusSuperseded}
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
                        <p className="fg-secondary" style={{ fontSize: '12px' }}>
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
      </div>
    </div>
  );
}
