import { useEffect, useId, useRef, type DialogHTMLAttributes } from 'react';
import type { KnowledgeDocumentMeta } from '@consumagent/protocol';
import type { KnowledgeDocumentExcerpt } from '../state/demo-data';
import type { ActiveCitationModal } from '../state/workbench-store';

export interface CitationDialogProps {
  citation: ActiveCitationModal | null;
  documents: KnowledgeDocumentMeta[];
  excerpts: Record<string, KnowledgeDocumentExcerpt>;
  onClose: () => void;
}

function statusPillClass(status: KnowledgeDocumentMeta['status']): string {
  if (status === 'active') return 'pill pill-emerald';
  if (status === 'superseded') return 'pill pill-amber';
  return 'pill';
}

function tierPillClass(tier: KnowledgeDocumentMeta['accessTier']): string {
  if (tier === 'confidential') return 'pill pill-rose';
  if (tier === 'internal') return 'pill pill-violet';
  return 'pill pill-cyan';
}

/**
 * Accessible native modal `<dialog>` for knowledge provenance & version lineage inspection.
 * Uses `showModal()`, `closedby="any"`, and the pointer-coordinate fallback for browsers
 * without native `closedBy` support (per Modern Web Guidance).
 */
export function CitationDialog({
  citation,
  documents,
  excerpts,
  onClose
}: CitationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (citation && !dialog.open) {
      dialog.showModal();
    } else if (!citation && dialog.open) {
      dialog.close();
    }
  }, [citation]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback light-dismiss when browser lacks native `closedBy` support.
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const doc = citation ? documents.find((d) => d.docId === citation.docId) : undefined;
  const excerpt = citation ? excerpts[citation.docId] : undefined;
  const lineageDocs = doc
    ? documents
        .filter((d) => d.lineageId === doc.lineageId)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    : [];

  return (
    <dialog
      ref={dialogRef}
      className="wb-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {citation && (
        <>
          <div className="dialog-header">
            <div className="stack-sm" style={{ gap: '6px' }}>
              <h1 id={titleId} className="dialog-title">
                {doc ? doc.title : `Citation ${citation.docId}`}
              </h1>
              <div className="row-wrap">
                <span className="pill pill-cyan mono">
                  {citation.docId}#L{citation.startLine}
                  {citation.endLine > citation.startLine ? `-L${citation.endLine}` : ''}
                </span>
                {doc && (
                  <>
                    <span className="pill mono">{doc.lineageId}</span>
                    <span className="pill mono">{doc.version}</span>
                    <span className={statusPillClass(doc.status)}>{doc.status}</span>
                    <span className={tierPillClass(doc.accessTier)}>{doc.accessTier}</span>
                  </>
                )}
              </div>
            </div>
            <form method="dialog">
              <button type="submit" className="btn" value="close" autoFocus>
                Close
              </button>
            </form>
          </div>

          <div className="dialog-body">
            {doc && (
              <div className="card-subtle stack-sm" style={{ gap: '6px' }}>
                <div className="row-wrap">
                  <span className="muted">Effective window:</span>
                  <span className="mono">
                    {doc.effectiveFrom} → {doc.effectiveUntil ?? 'present'}
                  </span>
                </div>
                <div className="row-wrap">
                  <span className="muted">Source URI:</span>
                  <span className="mono">{doc.sourceUri}</span>
                </div>
                {doc.changeSummary && <p className="secondary">{doc.changeSummary}</p>}
              </div>
            )}

            <section className="stack-sm">
              <h2 className="subsection-title">
                Cited Source Excerpt {excerpt ? `· ${excerpt.sectionPath}` : ''}
              </h2>
              {excerpt ? (
                <div className="card-subtle" style={{ background: 'var(--bg-inset)' }}>
                  {excerpt.lines.map((line) => {
                    const highlighted =
                      line.lineNumber >= citation.startLine && line.lineNumber <= citation.endLine;
                    return (
                      <div
                        key={line.lineNumber}
                        className="excerpt-line"
                        data-highlighted={highlighted ? 'true' : 'false'}
                      >
                        <span className="muted">L{line.lineNumber}</span>
                        <span>{line.content}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="muted">
                  Section excerpt not cached locally — live daemon supports full expansion via{' '}
                  <code className="mono">kb.readSection</code>.
                </p>
              )}
            </section>

            {lineageDocs.length > 0 && (
              <section className="stack-sm">
                <h2 className="subsection-title">
                  Temporal Version Lineage ({lineageDocs.length} revisions)
                </h2>
                <ol className="timeline-list">
                  {lineageDocs.map((rev) => (
                    <li key={rev.docId} className="timeline-item">
                      <span className={statusPillClass(rev.status)}>
                        {rev.version} · {rev.status}
                      </span>
                      <div className="stack-sm" style={{ gap: '2px' }}>
                        <div className="row-wrap">
                          <span className="mono" style={{ fontWeight: 600 }}>
                            {rev.docId}
                          </span>
                          <span className="muted mono">
                            {rev.effectiveFrom} → {rev.effectiveUntil ?? 'present'}
                          </span>
                          {rev.docId === citation.docId && (
                            <span className="pill pill-cyan">Cited</span>
                          )}
                        </div>
                        {rev.changeSummary && <p className="secondary">{rev.changeSummary}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
