import { useId, useMemo, useState } from 'react';
import type {
  AccessClearanceTier,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@consumagent/protocol';

export interface KnowledgeManagerViewProps {
  activeProjectId: string;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onInspectDocument: (docId: string) => void;
}

function statusPillClass(status: TemporalDocStatus): string {
  if (status === 'active') return 'pill pill-emerald';
  if (status === 'superseded') return 'pill pill-amber';
  return 'pill';
}

function tierPillClass(tier: AccessClearanceTier): string {
  if (tier === 'confidential') return 'pill pill-rose';
  if (tier === 'internal') return 'pill pill-violet';
  return 'pill pill-cyan';
}

export function KnowledgeManagerView({
  activeProjectId,
  collections,
  documents,
  onInspectDocument
}: KnowledgeManagerViewProps) {
  const [scopeFilter, setScopeFilter] = useState<'all' | KnowledgeScope>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TemporalDocStatus>('all');
  const [tierFilter, setTierFilter] = useState<'all' | AccessClearanceTier>('all');
  const [query, setQuery] = useState('');

  const searchId = useId();
  const scopeId = useId();
  const statusId = useId();
  const tierId = useId();

  // Enforce hard project isolation: only global collections or collections owned by activeProjectId.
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
      if (tierFilter !== 'all' && doc.accessTier !== tierFilter) {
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
  }, [documents, visibleCollectionIds, statusFilter, tierFilter, query]);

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
    <div className="stack-md">
      <section className="card">
        <div className="card-header">
          <div className="stack-sm" style={{ gap: '4px' }}>
            <h2 className="section-title">Scoped Temporal Hybrid Knowledge Base</h2>
            <p className="secondary">
              Single-file SQLite WAL (FTS5 + sqlite-vec) enforcing hard project isolation,
              clearance-tier ACL pre-filtering, and deterministic active-vs-superseded version routing.
            </p>
          </div>
          <span className="pill pill-cyan mono">
            {visibleCollections.length} collections · {filteredDocs.length} documents
          </span>
        </div>

        <div className="filter-bar">
          <div className="field-group" style={{ flex: 1, minInlineSize: '220px' }}>
            <label htmlFor={searchId}>Search titles, lineage IDs, or clause summaries</label>
            <input
              id={searchId}
              type="search"
              className="text-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g., POL-DATA-SEC, idempotency, PCI, ring buffer..."
            />
          </div>

          <div className="field-group">
            <label htmlFor={scopeId}>Collection Scope</label>
            <select
              id={scopeId}
              className="select-input"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as 'all' | KnowledgeScope)}
            >
              <option value="all">Global + Project</option>
              <option value="global">Global (Enterprise)</option>
              <option value="project">Project Scoped Only</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor={statusId}>Temporal Status</label>
            <select
              id={statusId}
              className="select-input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | TemporalDocStatus)}
            >
              <option value="all">All Versions</option>
              <option value="active">Active Only</option>
              <option value="superseded">Superseded</option>
              <option value="archived">Archived</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor={tierId}>Clearance Tier</label>
            <select
              id={tierId}
              className="select-input"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as 'all' | AccessClearanceTier)}
            >
              <option value="all">All Tiers</option>
              <option value="public">public</option>
              <option value="internal">internal</option>
              <option value="confidential">confidential</option>
            </select>
          </div>
        </div>
      </section>

      <section className="stack-sm">
        <h2 className="subsection-title">Authorized Collections</h2>
        <div className="dag-grid">
          {visibleCollections.map((col) => {
            const docCount = documents.filter((d) => d.collectionId === col.collectionId).length;
            return (
              <article key={col.collectionId} className="card-subtle stack-sm">
                <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: '0.86rem' }}>{col.name}</strong>
                  <span className={col.scope === 'global' ? 'pill pill-cyan' : 'pill pill-emerald'}>
                    {col.scope}
                  </span>
                </div>
                <div className="row-wrap">
                  <span className={tierPillClass(col.defaultTier)}>{col.defaultTier}</span>
                  <span className="pill mono">
                    {col.embeddingModel} ({col.embeddingDim}d)
                  </span>
                  <span className="muted mono">{docCount} docs</span>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="stack-sm">
        <h2 className="subsection-title">
          Temporal Version Lineage Timelines ({lineages.length})
        </h2>

        {lineages.length === 0 ? (
          <div className="card">
            <p className="secondary">No documents match the current scope, temporal, or clearance filter.</p>
          </div>
        ) : (
          lineages.map(({ lineageId, revisions }) => {
            const latest = revisions[revisions.length - 1];
            const col = latest ? collectionById.get(latest.collectionId) : undefined;
            return (
              <article key={lineageId} className="card">
                <div className="card-header">
                  <div className="stack-sm" style={{ gap: '4px' }}>
                    <div className="row-wrap">
                      <span className="pill pill-cyan mono">{lineageId}</span>
                      <h3 className="subsection-title">{latest?.title ?? lineageId}</h3>
                    </div>
                    {col && (
                      <span className="muted">
                        Collection: {col.name} ({col.scope})
                      </span>
                    )}
                  </div>
                  <span className="pill mono">{revisions.length} version(s)</span>
                </div>

                <ol className="timeline-list">
                  {revisions.map((doc) => (
                    <li key={doc.docId} className="timeline-item">
                      <div className="stack-sm" style={{ gap: '4px' }}>
                        <span className={statusPillClass(doc.status)}>
                          {doc.version} · {doc.status}
                        </span>
                        <span className={tierPillClass(doc.accessTier)}>{doc.accessTier}</span>
                      </div>

                      <div className="stack-sm" style={{ gap: '6px' }}>
                        <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                          <div className="row-wrap">
                            <span className="mono" style={{ fontWeight: 600 }}>
                              {doc.docId}
                            </span>
                            <span className="muted mono">
                              {doc.effectiveFrom} → {doc.effectiveUntil ?? 'present'}
                            </span>
                            {doc.supersedesDocId && (
                              <span className="muted mono">
                                supersedes {doc.supersedesDocId}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => onInspectDocument(doc.docId)}
                          >
                            Inspect Source &amp; Lineage
                          </button>
                        </div>
                        {doc.changeSummary && <p className="secondary">{doc.changeSummary}</p>}
                        <span className="muted mono">
                          {doc.sourceUri} · sha256:{doc.fileSha256}
                        </span>
                      </div>
                    </li>
                  ))}
                </ol>
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
