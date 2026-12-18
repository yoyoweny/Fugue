import {
  useCallback,
  useEffect,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import {
  DEFAULT_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  MIN_CANVAS_WIDTH,
  MIN_PANEL_WIDTH,
  SIDEBAR_WIDTH
} from './workbench-utils';

export interface UseWorkbenchResizeOptions {
  width: number;
  sidebarOpen: boolean;
  onPreviewWidthChange?: (nextWidth: number) => void;
  onWidthChange: (nextWidth: number) => void;
  onResizingChange?: (resizing: boolean) => void;
}

export function useWorkbenchResize({
  width,
  sidebarOpen,
  onPreviewWidthChange,
  onWidthChange,
  onResizingChange
}: UseWorkbenchResizeOptions) {
  const [dragging, setDragging] = useState(false);
  const [drawerAnimating, setDrawerAnimating] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => setDrawerAnimating(false), 185);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    onResizingChange?.(dragging);
  }, [dragging, onResizingChange]);

  useEffect(() => {
    return () => {
      onResizingChange?.(false);
    };
  }, [onResizingChange]);

  const clampPanelWidth = useCallback(
    (candidate: number): number => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const availableMax = Math.max(
        MIN_PANEL_WIDTH,
        Math.min(MAX_PANEL_WIDTH, vw - (sidebarOpen ? SIDEBAR_WIDTH : 0) - MIN_CANVAS_WIDTH)
      );
      return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(availableMax, candidate)));
    },
    [sidebarOpen]
  );

  // True 120 FPS live-following splitter resize: locks pointer capture across native webviews,
  // mutates `--right-panel-width` directly on `.fg-shell-grid` in RAF (0 React renders during drag).
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const handleEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      handleEl.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events in tests may not support pointer capture.
    }

    const shellEl =
      handleEl.closest<HTMLElement>('.fg-shell-grid') ??
      document.querySelector<HTMLElement>('.fg-shell-grid');
    if (shellEl) {
      shellEl.dataset.resizing = 'true';
    }

    const startX = event.clientX;
    const startWidth = width;
    let latestWidth = startWidth;
    let pendingWidth = startWidth;
    let rafId = 0;

    setDragging(true);
    window.dispatchEvent(new CustomEvent('fugue:workbench-resize-start'));

    const applyLiveWidth = (nextW: number) => {
      if (shellEl) {
        shellEl.style.setProperty('--right-panel-width', `${nextW}px`);
      }
      onPreviewWidthChange?.(nextW);
      window.dispatchEvent(
        new CustomEvent('fugue:workbench-width-live', { detail: { width: nextW } })
      );
    };

    const flushLive = () => {
      rafId = 0;
      if (pendingWidth !== latestWidth) {
        latestWidth = pendingWidth;
        applyLiveWidth(latestWidth);
      }
    };

    const handleMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      pendingWidth = clampPanelWidth(startWidth + delta);
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(flushLive);
      }
    };

    const handleEnd = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (pendingWidth !== latestWidth) {
        latestWidth = pendingWidth;
        applyLiveWidth(latestWidth);
      }
      if (shellEl) {
        shellEl.dataset.resizing = 'false';
      }
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released.
      }
      setDragging(false);
      window.dispatchEvent(
        new CustomEvent('fugue:workbench-resize-end', { detail: { width: latestWidth } })
      );
      onWidthChange(latestWidth);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(width + 16));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(width - 16));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(DEFAULT_PANEL_WIDTH));
    }
  };

  const resetWidthToDefault = () => {
    onWidthChange(clampPanelWidth(DEFAULT_PANEL_WIDTH));
  };

  return {
    dragging,
    drawerAnimating,
    clampPanelWidth,
    handleResizePointerDown,
    handleResizeKeyDown,
    resetWidthToDefault
  };
}
