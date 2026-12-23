export const INITIAL_VISIBLE_MESSAGE_WINDOW = 40;
export const MESSAGE_WINDOW_PAGE_SIZE = 40;

export interface MessageWindowSlice<T> {
  visibleMessages: T[];
  hiddenCount: number;
  startIndex: number;
}

/**
 * Slices a conversation transcript to its trailing `visibleCount` messages (`40` initial)
 * so multi-hundred-turn threads mount immediately without upfront layout cost.
 */
export function sliceVisibleMessageWindow<T>(
  messages: readonly T[],
  visibleCount: number = INITIAL_VISIBLE_MESSAGE_WINDOW
): MessageWindowSlice<T> {
  const safeLimit = Math.max(1, Math.floor(visibleCount));
  if (messages.length <= safeLimit) {
    return {
      visibleMessages: [...messages],
      hiddenCount: 0,
      startIndex: 0
    };
  }
  const startIndex = messages.length - safeLimit;
  return {
    visibleMessages: messages.slice(startIndex),
    hiddenCount: startIndex,
    startIndex
  };
}
