import type { ChatTurnMessage } from '../../state/workbench-types';

export const ESTIMATED_MESSAGE_ROW_HEIGHT = 136;
export const DEFAULT_VIRTUAL_VIEWPORT_HEIGHT = 760;
export const VIRTUAL_OVERSCAN_COUNT = 5;
export const VIRTUAL_ROW_GAP = 28;

export interface VirtualRangeResult {
  startIndex: number;
  endIndex: number;
  topPadding: number;
  bottomPadding: number;
  totalHeight: number;
}

export function estimateMessageHeight(msg: ChatTurnMessage): number {
  if (msg.kind === 'aborted' || msg.kind === 'bridge_fallback') {
    return 56;
  }
  const lineEstimate = Math.max(1, Math.ceil(msg.text.length / 68));
  const textHeight = Math.min(360, lineEstimate * 24 + 44);
  const thinkingBoost = msg.thinking ? 34 : 0;
  const toolsBoost = msg.toolSteps && msg.toolSteps.length > 0 ? 44 : 0;
  const attachmentBoost = msg.attachments && msg.attachments.length > 0 ? 140 : 0;
  return Math.max(76, textHeight + thinkingBoost + toolsBoost + attachmentBoost + VIRTUAL_ROW_GAP);
}

/**
 * Binary-search variable-height virtual list window calculator (O(log N) per scroll frame).
 * Locks 200+ turn threads to rendering ONLY the viewport slice + overscan rows at 60fps.
 */
export function computeVirtualMessageRange(params: {
  heights: readonly number[];
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
  anchorBottom?: boolean;
}): VirtualRangeResult {
  const count = params.heights.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: -1, topPadding: 0, bottomPadding: 0, totalHeight: 0 };
  }

  const overscan = Math.max(1, params.overscan ?? VIRTUAL_OVERSCAN_COUNT);
  const viewportHeight = Math.max(200, params.viewportHeight || DEFAULT_VIRTUAL_VIEWPORT_HEIGHT);

  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let i = 0; i < count; i += 1) {
    offsets[i + 1] = offsets[i]! + Math.max(40, params.heights[i] ?? ESTIMATED_MESSAGE_ROW_HEIGHT);
  }
  const totalHeight = offsets[count] ?? 0;
  const effectiveScrollTop = params.anchorBottom
    ? Math.max(0, totalHeight - viewportHeight)
    : Math.max(0, Math.min(params.scrollTop, Math.max(0, totalHeight - viewportHeight)));
  const viewBottom = effectiveScrollTop + viewportHeight;

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((offsets[mid + 1] ?? 0) <= effectiveScrollTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  lo = firstVisible;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((offsets[mid] ?? 0) < viewBottom) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const lastVisible = lo;

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(count - 1, lastVisible + overscan);
  const topPadding = offsets[startIndex] ?? 0;
  const bottomPadding = Math.max(0, totalHeight - (offsets[endIndex + 1] ?? totalHeight));

  return { startIndex, endIndex, topPadding, bottomPadding, totalHeight };
}
