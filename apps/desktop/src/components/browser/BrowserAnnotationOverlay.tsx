import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { Crop, PaperPlaneRight, X } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  FALLBACK_ANNOTATION_PNG_DATA_URL,
  buildBrowserAnnotationPayload,
  cropImageDataUrlToPng,
  isValidAnnotationRect,
  normalizeAnnotationRect,
  type BrowserAnnotationPayload,
  type BrowserAnnotationRect
} from './annotation-helpers';

export interface BrowserAnnotationOverlayProps {
  locale: EffectiveLocale;
  url: string;
  snapshotDataUrl: string | null;
  capturing?: boolean;
  initialRect?: BrowserAnnotationRect | null;
  onCancel: () => void;
  onAttach: (payload: BrowserAnnotationPayload) => void;
}

export function BrowserAnnotationOverlay({
  locale,
  url,
  snapshotDataUrl,
  capturing = false,
  initialRect = null,
  onCancel,
  onAttach
}: BrowserAnnotationOverlayProps) {
  const m = getMessages(locale);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);

  const [selectionRect, setSelectionRect] = useState<BrowserAnnotationRect | null>(initialRect);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState('');
  const [attaching, setAttaching] = useState(false);

  const hasSelection = isValidAnnotationRect(selectionRect);

  // Allow Escape anywhere to exit annotation mode and immediately restore native WebContentsView.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const readStagePoint = useCallback((clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const bounds = stage.getBoundingClientRect();
    return {
      x: clientX - bounds.left,
      y: clientY - bounds.top,
      width: bounds.width,
      height: bounds.height
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target?.closest('[data-testid="browser-annotation-composer"]') ||
      target?.closest('[data-testid="browser-annotation-hint"]')
    ) {
      return;
    }
    const pt = readStagePoint(event.clientX, event.clientY);
    dragOriginRef.current = { x: pt.x, y: pt.y };
    setDragging(true);
    setSelectionRect({ x: Math.round(pt.x), y: Math.round(pt.y), width: 0, height: 0 });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragOriginRef.current) {
      return;
    }
    const pt = readStagePoint(event.clientX, event.clientY);
    setSelectionRect(
      normalizeAnnotationRect(dragOriginRef.current.x, dragOriginRef.current.y, pt.x, pt.y, {
        width: pt.width,
        height: pt.height
      })
    );
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    setDragging(false);

    if (!origin) {
      return;
    }
    const pt = readStagePoint(event.clientX, event.clientY);
    const finalRect = normalizeAnnotationRect(origin.x, origin.y, pt.x, pt.y, {
      width: pt.width,
      height: pt.height
    });
    if (isValidAnnotationRect(finalRect)) {
      setSelectionRect(finalRect);
      noteInputRef.current?.focus();
    } else {
      setSelectionRect(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (attaching) {
      return;
    }
    const stageBounds = stageRef.current?.getBoundingClientRect();
    const viewport = {
      width: Math.max(1, Math.round(stageBounds?.width ?? 1280)),
      height: Math.max(1, Math.round(stageBounds?.height ?? 800))
    };
    const effectiveRect: BrowserAnnotationRect = isValidAnnotationRect(selectionRect)
      ? selectionRect
      : { x: 0, y: 0, width: viewport.width, height: viewport.height };

    setAttaching(true);
    try {
      const croppedImage = await cropImageDataUrlToPng(
        snapshotDataUrl ?? FALLBACK_ANNOTATION_PNG_DATA_URL,
        effectiveRect,
        viewport
      );
      const payload = buildBrowserAnnotationPayload({
        url,
        note,
        rect: effectiveRect,
        locale,
        croppedImage
      });
      onAttach(payload);
    } finally {
      setAttaching(false);
    }
  };

  return (
    <div
      data-testid="browser-annotation-overlay"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--surface-panel,var(--surface-workbench))]"
    >
      {/* Slim non-overlapping top instruction bar (keeps webpage header 100% visible) */}
      <div
        data-testid="browser-annotation-hint"
        className="flex shrink-0 items-center gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-panel,var(--surface-workbench))] px-3 py-1.5 text-[11.5px] text-[var(--ink-secondary)]"
      >
        <Crop
          size={13}
          weight="regular"
          className="shrink-0 text-[var(--accent-ink)]"
          aria-hidden="true"
        />
        <span className="truncate">{m.rightPanel.browser.annotateRegionHint}</span>
        {capturing && (
          <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">…</span>
        )}
      </div>

      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        className="relative min-h-0 flex-1 cursor-crosshair select-none touch-none overflow-hidden"
      >
        {/* Frozen HD snapshot underneath interactive region selection */}
        {snapshotDataUrl ? (
          <img
            src={snapshotDataUrl}
            alt=""
            draggable={false}
            data-testid="browser-freeze-frame"
            className="pointer-events-none h-full w-full select-none object-contain object-top"
          />
        ) : (
          <div
            data-testid="browser-annotation-fallback-backdrop"
            className="pointer-events-none flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[var(--surface-panel,var(--surface-workbench))] px-6 text-center"
          >
            <span className="max-w-full truncate font-mono text-[11.5px] text-[var(--ink-muted)]">
              {url}
            </span>
          </div>
        )}

        {/* Subtle calm scrim before selection is drawn */}
        {!selectionRect && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[var(--scrim-base)] opacity-35 transition-opacity"
          />
        )}

        {/* Dragged selection spotlight rectangle */}
        {selectionRect && (selectionRect.width > 0 || selectionRect.height > 0) && (
          <div
            data-testid="browser-annotation-selection"
            style={{
              left: `${selectionRect.x}px`,
              top: `${selectionRect.y}px`,
              width: `${selectionRect.width}px`,
              height: `${selectionRect.height}px`,
              boxShadow: '0 0 0 9999px rgba(18, 18, 18, 0.24)'
            }}
            className="pointer-events-none absolute rounded-[4px] outline-2 outline-[var(--accent-ink)]"
          >
            {hasSelection && (
              <span className="absolute -top-6 left-0 rounded-md bg-[var(--surface-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-primary)] shadow-[var(--shadow-popover)]">
                {selectionRect.width}×{selectionRect.height}
              </span>
            )}
          </div>
        )}

        {/* Bottom single-layer floating annotation composer */}
        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          data-testid="browser-annotation-composer"
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute right-3 bottom-3 left-3 z-20 mx-auto flex max-w-[560px] cursor-default items-center gap-2 rounded-xl bg-[var(--surface-elevated)] px-2.5 py-2 shadow-[var(--shadow-popover)]"
        >
        <input
          ref={noteInputRef}
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={m.rightPanel.browser.annotationNotePlaceholder}
          aria-label={m.rightPanel.browser.annotationNotePlaceholder}
          data-testid="browser-annotation-note-input"
          className="h-8 min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
        />

        <button
          type="submit"
          disabled={attaching}
          data-action="attach-annotation"
          data-testid="browser-annotation-attach-btn"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
        >
          <PaperPlaneRight size={13} weight="regular" aria-hidden="true" />
          <span>{m.rightPanel.browser.attachAnnotationToChat}</span>
        </button>

        <button
          type="button"
          data-action="cancel-annotation"
          data-testid="browser-annotation-cancel-btn"
          onClick={onCancel}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <X size={13} weight="regular" aria-hidden="true" />
          <span>{m.common.cancel}</span>
        </button>
      </form>
      </div>
    </div>
  );
}
