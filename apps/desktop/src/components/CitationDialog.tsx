import { useEffect, useId, useRef, type DialogHTMLAttributes } from 'react';
import type { KnowledgeDocumentMeta } from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';
import type { KnowledgeDocumentExcerpt } from '../state/demo-data';
import type { ActiveCitationModal } from '../state/workbench-store';

export interface CitationDialogProps {
  locale: EffectiveLocale;
  citation: ActiveCitationModal | null;
  documents: KnowledgeDocumentMeta[];
  excerpts: Record<string, KnowledgeDocumentExcerpt>;
  onClose: () => void;
}

export function CitationDialog({
  locale,
  citation,
  documents,
  excerpts,
  onClose
}: CitationDialogProps) {
  const m = getMessages(locale);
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
      className="fg-dialog"
      style={{ inlineSize: 'min(640px, calc(100vw - 32px))' }}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {citation && (
        <>
          <div className="fg-dialog-header">
            <div className="fg-stack-sm" style={{ gap: '6px' }}>
              <h1 id={titleId} className="fg-dialog-title">
                {doc ? doc.title : m.citation.titleFallback(citation.docId)}
              </h1>
              <div className="fg-row" style={{ gap: '6px' }}>
                <span className="fg-subtle-tag mono">
                  {citation.docId}#L{citation.startLine}
                  {citation.endLine > citation.startLine ? `-L${citation.endLine}` : ''}
                </span>
                {doc && (
                  <>
                    <span
                      className="fg-subtle-tag"
                      data-tone={doc.status === 'active' ? 'emerald' : 'amber'}
                    >
                      {doc.version} · {doc.status === 'active' ? m.kb.statusActive : m.kb.statusSuperseded}
                    </span>
                    <span className="fg-subtle-tag">
                      {formatAccessTier(doc.accessTier, locale)}
                    </span>
                  </>
                )}
              </div>
            </div>
            <form method="dialog">
              <button
                type="submit"
                className="fg-icon-btn"
                value="close"
                aria-label={m.common.close}
                autoFocus
              >
                ✕
              </button>
            </form>
          </div>

          <div className="fg-dialog-body">
            {doc && (
              <div className="fg-panel-card" style={{ gap: '4px' }}>
                <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                  {m.kb.effectiveWindow}: {doc.effectiveFrom} → {doc.effectiveUntil ?? m.kb.untilPresent}
                </span>
                <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                  {doc.sourceUri}
                </span>
                {doc.changeSummary && (
                  <p className="fg-secondary" style={{ marginTop: '4px' }}>
                    {doc.changeSummary}
                  </p>
                )}
              </div>
            )}

            <section className="fg-stack-sm">
              <strong style={{ fontSize: '13px' }}>
                {m.citation.sourceExcerpt}
                {excerpt ? ` · ${excerpt.sectionPath}` : ''}
              </strong>
              {excerpt ? (
                <div
                  className="fg-panel-card"
                  style={{ background: 'var(--bg-code)', padding: '8px' }}
                >
                  {excerpt.lines.map((line) => {
                    const highlighted =
                      line.lineNumber >= citation.startLine && line.lineNumber <= citation.endLine;
                    return (
                      <div
                        key={line.lineNumber}
                        className="fg-excerpt-line"
                        data-highlighted={highlighted ? 'true' : 'false'}
                      >
                        <span className="fg-muted">L{line.lineNumber}</span>
                        <span>{line.content}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="fg-muted">{m.citation.noLocalExcerpt}</p>
              )}
            </section>

            {lineageDocs.length > 0 && (
              <section className="fg-stack-sm">
                <strong style={{ fontSize: '13px' }}>
                  {m.citation.versionLineage(lineageDocs.length)}
                </strong>
                <div className="fg-stack-sm">
                  {lineageDocs.map((rev) => (
                    <div key={rev.docId} className="fg-task-item">
                      <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                        <div className="fg-row" style={{ gap: '6px' }}>
                          <span
                            className="fg-subtle-tag mono"
                            data-tone={rev.status === 'active' ? 'emerald' : 'amber'}
                          >
                            {rev.version}
                          </span>
                          <span className="fg-muted mono" style={{ fontSize: '12px' }}>
                            {rev.effectiveFrom} → {rev.effectiveUntil ?? m.kb.untilPresent}
                          </span>
                        </div>
                        {rev.docId === citation.docId && (
                          <span className="fg-subtle-tag">{m.citation.citedBadge}</span>
                        )}
                      </div>
                      {rev.changeSummary && (
                        <p className="fg-secondary" style={{ fontSize: '12.5px' }}>
                          {rev.changeSummary}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
