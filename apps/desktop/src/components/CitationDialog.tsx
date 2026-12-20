import { useEffect, useState } from 'react';
import { BookOpenText, ClockCounterClockwise } from '@phosphor-icons/react';
import type { KnowledgeDocumentMeta } from '@fugue/protocol';
import { formatAccessTier, getMessages, type EffectiveLocale } from '../i18n';
import type { KnowledgeDocumentExcerpt } from '../state/demo-data';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import type { ActiveCitationModal } from '../state/workbench-store';
import { DialogShell } from './ui/DialogShell';

export interface CitationDialogProps {
  locale: EffectiveLocale;
  citation: ActiveCitationModal | null;
  documents: KnowledgeDocumentMeta[];
  excerpts: Record<string, KnowledgeDocumentExcerpt>;
  onLoadExcerpt?: (
    docId: string,
    startLine: number,
    endLine: number
  ) => Promise<KnowledgeDocumentExcerpt | string | undefined>;
  excerptLoading?: boolean;
  excerptError?: string | null;
  onClose: () => void;
}

function buildExcerptFromRawText(
  docId: string,
  startLine: number,
  endLine: number,
  rawText: string
): KnowledgeDocumentExcerpt {
  const rawLines = rawText.replace(/\r\n/g, '\n').split('\n');
  const firstLineNumber = rawLines.length >= endLine ? 1 : Math.max(1, startLine);
  return {
    docId,
    sectionId: 'live',
    sectionPath: `L${startLine}${endLine > startLine ? `-L${endLine}` : ''}`,
    lines: rawLines.map((content, idx) => ({
      lineNumber: firstLineNumber + idx,
      content
    }))
  };
}

export function CitationDialog({
  locale,
  citation,
  documents,
  excerpts,
  onLoadExcerpt,
  excerptLoading: externalLoading = false,
  excerptError: externalError = null,
  onClose
}: CitationDialogProps) {
  const m = getMessages(locale);

  const [fetchedExcerpt, setFetchedExcerpt] = useState<KnowledgeDocumentExcerpt | null>(null);
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);

  const cachedExcerpt = citation ? ownRecordGet(excerpts, citation.docId) : undefined;

  useEffect(() => {
    setFetchedExcerpt(null);
    setInternalError(null);

    if (!citation || cachedExcerpt || !onLoadExcerpt) {
      setInternalLoading(false);
      return;
    }

    const { docId, startLine, endLine } = citation;
    let cancelled = false;
    setInternalLoading(true);
    void onLoadExcerpt(docId, startLine, endLine)
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (typeof result === 'string') {
          const trimmed = result.trim();
          if (trimmed.length > 0) {
            setFetchedExcerpt(buildExcerptFromRawText(docId, startLine, endLine, result));
          }
        } else if (result && result.lines.length > 0) {
          setFetchedExcerpt(result);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setInternalError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInternalLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [citation?.docId, citation?.startLine, citation?.endLine, cachedExcerpt, onLoadExcerpt]);

  const doc = citation ? documents.find((d) => d.docId === citation.docId) : undefined;
  const excerpt = cachedExcerpt ?? (fetchedExcerpt?.docId === citation?.docId ? fetchedExcerpt : undefined);
  const isLoading = externalLoading || internalLoading;
  const loadError = externalError || internalError;

  const lineageDocs = doc
    ? documents
        .filter((d) => d.lineageId === doc.lineageId)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    : [];

  const lineRangeTag = citation
    ? `${citation.docId}#L${citation.startLine}${
        citation.endLine > citation.startLine ? `-L${citation.endLine}` : ''
      }`
    : '';

  const formatStatusBadge = (status: KnowledgeDocumentMeta['status']) => {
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
    <DialogShell
      open={Boolean(citation)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={citation ? (doc ? doc.title : m.citation.titleFallback(citation.docId)) : ''}
      closeLabel={m.common.close}
      size="md"
      layer="nested"
      headerExtra={
        citation ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
              {lineRangeTag}
            </span>
            {doc && (() => {
              const badge = formatStatusBadge(doc.status);
              return (
                <>
                  <span className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium ${badge.className}`}>
                    {doc.version} · {badge.label}
                  </span>
                  <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                    {formatAccessTier(doc.accessTier, locale)}
                  </span>
                </>
              );
            })()}
          </div>
        ) : undefined
      }
    >
      {citation && (
        <div className="flex flex-1 min-h-0 flex-col gap-5 overflow-y-auto px-6 pb-6">
          <div className="h-px bg-[var(--edge-whisper)]" />

          {doc && (
            <section className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[11.5px] text-[var(--ink-muted)]">
                <span>
                  {m.kb.effectiveWindow}: {doc.effectiveFrom} → {doc.effectiveUntil ?? m.kb.untilPresent}
                </span>
                <span className="truncate">{doc.sourceUri}</span>
              </div>
              {doc.changeSummary && (
                <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                  {doc.changeSummary}
                </p>
              )}
            </section>
          )}

          <section className="flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)]">
              <BookOpenText size={14} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
              <span>
                {m.citation.sourceExcerpt}
                {excerpt ? ` · ${excerpt.sectionPath}` : ''}
              </span>
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 py-3 text-[12.5px] text-[var(--ink-muted)]">
                <span className="fg-dot-pulse" aria-hidden="true" />
                <span>{m.kb.loadingExcerpt}</span>
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12.5px] text-[var(--tone-rose)]"
              >
                {m.kb.excerptLoadFailed}: {loadError}
              </div>
            ) : excerpt ? (
              <div className="overflow-x-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[12px] leading-relaxed">
                {excerpt.lines.map((line) => {
                  const highlighted =
                    line.lineNumber >= citation.startLine && line.lineNumber <= citation.endLine;
                  return (
                    <div
                      key={line.lineNumber}
                      className={`grid grid-cols-[44px_minmax(0,1fr)] gap-2 rounded-md px-2 py-0.5 ${
                        highlighted
                          ? 'bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      <span
                        className={
                          highlighted
                            ? 'font-semibold text-[var(--accent-ink)] select-none'
                            : 'text-[var(--ink-muted)] select-none'
                        }
                      >
                        L{line.lineNumber}
                      </span>
                      <span className="whitespace-pre-wrap break-words">{line.content}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12.5px] text-[var(--ink-muted)]">{m.citation.noLocalExcerpt}</p>
            )}
          </section>

          {lineageDocs.length > 0 && (
            <>
              <div className="h-px bg-[var(--edge-whisper)]" />
              <section className="flex flex-col gap-2.5">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  <ClockCounterClockwise size={14} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                  <span>{m.citation.versionLineage(lineageDocs.length)}</span>
                </div>
                <div className="flex flex-col gap-1">
                  {lineageDocs.map((rev) => {
                    const isCited = rev.docId === citation.docId;
                    const badge = formatStatusBadge(rev.status);
                    return (
                      <div
                        key={rev.docId}
                        className={`flex flex-col gap-1 rounded-lg px-3 py-2 ${
                          isCited ? 'bg-[var(--surface-field)]' : ''
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${badge.className}`}>
                              {rev.version}
                            </span>
                            <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                              {rev.effectiveFrom} → {rev.effectiveUntil ?? m.kb.untilPresent}
                            </span>
                          </div>
                          {isCited && (
                            <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ink)]">
                              {m.citation.citedBadge}
                            </span>
                          )}
                        </div>
                        {rev.changeSummary && (
                          <p className="text-[12.5px] text-[var(--ink-secondary)]">
                            {rev.changeSummary}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </DialogShell>
  );
}
