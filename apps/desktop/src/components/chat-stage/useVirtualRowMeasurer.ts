import { useCallback, useEffect, useRef } from 'react';
import { VIRTUAL_ROW_GAP } from './virtual-range';

/**
 * Provides referentially stable per-message ref callbacks backed by a single shared
 * `ResizeObserver` and rAF-coalesced version bumps, eliminating per-render ref churn
 * and forced synchronous layout reflows during streaming.
 */
export function useVirtualRowMeasurer(
  conversationKey: string,
  onHeightsChanged: () => void
) {
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const rowRefCallbacksRef = useRef<Map<string, (node: HTMLDivElement | null) => void>>(new Map());
  const rowNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const nodeToMsgIdRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const rowResizeObserverRef = useRef<ResizeObserver | null>(null);
  const measureFlushRafRef = useRef<number | null>(null);
  const prevConversationKeyRef = useRef(conversationKey);
  const onHeightsChangedRef = useRef(onHeightsChanged);
  onHeightsChangedRef.current = onHeightsChanged;

  // Reset cached row heights synchronously during render on conversation switch without clearing
  // `rowNodesRef` or `rowRefCallbacksRef` in an effect (React automatically detaches old rows
  // via `cb(null)` during commit, so newly mounted rows stay intact for ResizeObserver).
  if (prevConversationKeyRef.current !== conversationKey) {
    prevConversationKeyRef.current = conversationKey;
    measuredHeightsRef.current.clear();
  }

  const scheduleFlush = useCallback(() => {
    if (measureFlushRafRef.current !== null) return;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      measureFlushRafRef.current = window.requestAnimationFrame(() => {
        measureFlushRafRef.current = null;
        onHeightsChangedRef.current();
      });
    } else {
      onHeightsChangedRef.current();
    }
  }, []);

  const recordMeasuredHeight = useCallback(
    (msgId: string, rawHeight: number) => {
      const nextHeight = Math.round(rawHeight) + VIRTUAL_ROW_GAP;
      if (nextHeight <= VIRTUAL_ROW_GAP) return;
      const prev = measuredHeightsRef.current.get(msgId);
      if (prev === undefined || Math.abs(prev - nextHeight) >= 4) {
        measuredHeightsRef.current.set(msgId, nextHeight);
        scheduleFlush();
      }
    },
    [scheduleFlush]
  );

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const msgId = nodeToMsgIdRef.current.get(entry.target);
        if (!msgId) continue;
        const borderHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        recordMeasuredHeight(msgId, borderHeight);
      }
    });
    rowResizeObserverRef.current = observer;
    for (const node of rowNodesRef.current.values()) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
      if (rowResizeObserverRef.current === observer) rowResizeObserverRef.current = null;
      if (measureFlushRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(measureFlushRafRef.current);
        measureFlushRafRef.current = null;
      }
    };
  }, [recordMeasuredHeight]);

  // If a DOM node happens to remain mounted across a conversationKey change, re-trigger
  // observation so its height is freshly recorded into the cleared height map.
  useEffect(() => {
    const observer = rowResizeObserverRef.current;
    if (!observer) return;
    for (const [msgId, node] of rowNodesRef.current.entries()) {
      if (!measuredHeightsRef.current.has(msgId)) {
        observer.unobserve(node);
        observer.observe(node);
      }
    }
  }, [conversationKey]);

  const getRowRef = useCallback(
    (msgId: string): ((node: HTMLDivElement | null) => void) => {
      let cb = rowRefCallbacksRef.current.get(msgId);
      if (!cb) {
        cb = (node: HTMLDivElement | null) => {
          const prevNode = rowNodesRef.current.get(msgId);
          if (prevNode === node) return;
          if (prevNode) {
            rowResizeObserverRef.current?.unobserve(prevNode);
            rowNodesRef.current.delete(msgId);
          }
          if (!node) {
            rowRefCallbacksRef.current.delete(msgId);
            return;
          }
          rowNodesRef.current.set(msgId, node);
          nodeToMsgIdRef.current.set(node, msgId);
          const observer = rowResizeObserverRef.current;
          if (observer) {
            observer.observe(node);
          } else {
            recordMeasuredHeight(msgId, node.getBoundingClientRect().height);
          }
        };
        rowRefCallbacksRef.current.set(msgId, cb);
      }
      return cb;
    },
    [recordMeasuredHeight]
  );

  return { measuredHeightsRef, getRowRef };
}
