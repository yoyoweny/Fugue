export const LARGE_PASTE_LINE_THRESHOLD = 30;
export const LARGE_PASTE_CHAR_THRESHOLD = 2_400;
const PASTE_DELTA_DETECT_THRESHOLD = 200;

export interface PastedTextSnippet {
  id: string;
  text: string;
  lineCount: number;
  charCount: number;
  previewLine: string;
}

export interface QuotedMessageContext {
  messageId: string;
  preview: string;
  fullText: string;
}

export function countLinesInText(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').length;
}

/**
 * Returns true when pasted text exceeds `30` lines or `2,400` characters (`§5`).
 */
export function shouldCollapsePastedText(text: string): boolean {
  if (!text) return false;
  return text.length > LARGE_PASTE_CHAR_THRESHOLD || countLinesInText(text) > LARGE_PASTE_LINE_THRESHOLD;
}

export function createPastedSnippet(rawText: string, idPrefix = 'paste'): PastedTextSnippet {
  const lineCount = countLinesInText(rawText);
  const firstNonEmpty =
    rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  const previewLine = firstNonEmpty.length > 48 ? `${firstNonEmpty.slice(0, 47)}…` : firstNonEmpty;
  return {
    id: `${idPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text: rawText,
    lineCount,
    charCount: rawText.length,
    previewLine
  };
}

export function createQuotedMessageContext(messageId: string, fullText: string): QuotedMessageContext {
  const flattened = fullText.replace(/\s+/g, ' ').trim();
  const preview = flattened.length > 48 ? `${flattened.slice(0, 48)}…` : flattened;
  return {
    messageId,
    preview,
    fullText: fullText.trim()
  };
}

/**
 * Detects an atomic paste insertion (`>= 200` added chars compared to `prevDraft`) and,
 * if the inserted slice exceeds `30` lines or `2,400` chars, extracts it into a collapsible chip.
 */
export function detectLargePasteChange(
  prevDraft: string,
  nextDraft: string
): { collapsedSnippet: PastedTextSnippet; remainingDraft: string } | null {
  if (nextDraft.length <= prevDraft.length) return null;

  let prefixLen = 0;
  const maxPrefix = Math.min(prevDraft.length, nextDraft.length);
  while (prefixLen < maxPrefix && prevDraft.charCodeAt(prefixLen) === nextDraft.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(prevDraft.length - prefixLen, nextDraft.length - prefixLen);
  while (
    suffixLen < maxSuffix &&
    prevDraft.charCodeAt(prevDraft.length - 1 - suffixLen) ===
      nextDraft.charCodeAt(nextDraft.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }

  const inserted = nextDraft.slice(prefixLen, nextDraft.length - suffixLen);
  if (
    inserted.length < PASTE_DELTA_DETECT_THRESHOLD &&
    countLinesInText(inserted) <= LARGE_PASTE_LINE_THRESHOLD
  ) {
    return null;
  }
  if (!shouldCollapsePastedText(inserted)) return null;

  const remainingDraft = prevDraft.slice(0, prefixLen) + prevDraft.slice(prevDraft.length - suffixLen);
  return {
    collapsedSnippet: createPastedSnippet(inserted),
    remainingDraft
  };
}

/**
 * Reassembles optional quote header + collapsed pasted snippets + typed draft on send.
 */
export function assemblePromptWithSnippetsAndQuote(
  draft: string,
  snippets: readonly PastedTextSnippet[],
  quote?: QuotedMessageContext | null
): string {
  const sections: string[] = [];
  if (quote?.fullText) {
    const quoteLines = quote.fullText
      .split(/\r?\n/)
      .slice(0, 12)
      .map((line) => `> ${line}`)
      .join('\n');
    sections.push(quoteLines);
  }
  for (const snippet of snippets) {
    if (snippet.text.trim()) {
      sections.push(snippet.text);
    }
  }
  const trimmedDraft = draft.trim();
  if (trimmedDraft) {
    sections.push(trimmedDraft);
  }
  return sections.join('\n\n');
}
