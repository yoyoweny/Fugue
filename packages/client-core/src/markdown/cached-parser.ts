import { parseMarkdownAst } from './block-parser.js';
import type { MarkdownBlockNode } from './types.js';

export interface CachedMarkdownAstResult {
  blocks: MarkdownBlockNode[];
  blockKeys: string[];
  cacheHit: boolean;
  /** True when closed prefix blocks were reused incrementally while parsing only the streaming tail. */
  incrementalPrefixHit?: boolean;
}

const MAX_AST_CACHE_ENTRIES = 256;
const MAX_PREFIX_CACHE_ENTRIES = 64;
const MIN_INCREMENTAL_PREFIX_CHARS = 128;

interface CachedAstEntry {
  blocks: MarkdownBlockNode[];
  blockKeys: string[];
  keyCounts: Map<string, number>;
}

const astCache = new Map<string, CachedAstEntry>();
const closedPrefixCache = new Map<string, CachedAstEntry>();

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildBlockSignature(block: MarkdownBlockNode): string {
  switch (block.type) {
    case 'heading':
      return `h${block.rawLevel}:${block.text}`;
    case 'paragraph':
      return `p:${block.text}`;
    case 'code_block':
      return `code:${block.language}:${block.lineCount}:${fnv1aHex(block.code)}`;
    case 'math_block':
      return `math:${block.expression}`;
    case 'thematic_break':
      return 'hr';
    case 'blockquote':
      return `bq:${block.text}`;
    case 'list':
      return `list:${block.ordered ? block.start : 'u'}:${block.items.length}:${fnv1aHex(JSON.stringify(block.items))}`;
    case 'table':
      return `tbl:${block.headers.length}x${block.rows.length}:${fnv1aHex(JSON.stringify(block.rows))}`;
  }
}

function buildEntryFromBlocks(
  blocks: MarkdownBlockNode[],
  initialCounts?: ReadonlyMap<string, number>
): CachedAstEntry {
  const keyCounts = new Map<string, number>(initialCounts);
  const blockKeys = blocks.map((block) => {
    const base = `${block.type}_${fnv1aHex(buildBlockSignature(block))}`;
    const count = keyCounts.get(base) ?? 0;
    keyCounts.set(base, count + 1);
    return `${base}_${count}`;
  });
  return { blocks, blockKeys, keyCounts };
}

/**
 * Finds the last top-level safe closed block boundary (`\n\n` outside fenced code or `$$` math)
 * so streaming appends can reuse all already-closed prefix AST blocks in O(1) without reparsing.
 */
function findLastClosedTopLevelBoundary(markdown: string): number {
  const len = markdown.length;
  if (len < MIN_INCREMENTAL_PREFIX_CHARS) return -1;

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;
  let inMathBlock = false;
  let lastSafeBoundary = -1;
  let lineStart = 0;

  while (lineStart < len) {
    let lineEnd = markdown.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = len;
    const rawLine = markdown.slice(lineStart, lineEnd);
    const trimmed = rawLine.trim();

    if (activeFenceChar !== null) {
      let count = 0;
      while (count < trimmed.length && trimmed[count] === activeFenceChar) count += 1;
      if (count >= activeFenceLen && trimmed.slice(count).trim().length === 0) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    } else if (inMathBlock) {
      if (trimmed === '$$') {
        inMathBlock = false;
      }
    } else {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fenceMatch) {
        activeFenceChar = fenceMatch[1]![0] as '`' | '~';
        activeFenceLen = fenceMatch[1]!.length;
      } else if (trimmed === '$$') {
        inMathBlock = true;
      } else if (trimmed.length === 0 && lineEnd < len) {
        // Blank line outside fences/math ends preceding top-level block cleanly.
        const boundary = lineEnd + 1;
        if (boundary >= MIN_INCREMENTAL_PREFIX_CHARS && boundary < len) {
          lastSafeBoundary = boundary;
        }
      }
    }
    lineStart = lineEnd + 1;
  }

  return lastSafeBoundary;
}

function storePrefixCache(prefix: string, entry: CachedAstEntry): void {
  if (prefix.length > 200_000) return;
  if (closedPrefixCache.has(prefix)) {
    closedPrefixCache.delete(prefix);
  } else if (closedPrefixCache.size >= MAX_PREFIX_CACHE_ENTRIES) {
    const oldest = closedPrefixCache.keys().next().value;
    if (oldest !== undefined) closedPrefixCache.delete(oldest);
  }
  closedPrefixCache.set(prefix, entry);
}

/**
 * Memoized Markdown AST parser with closed-block incremental prefix caching and stable
 * per-block content keys for 60fps virtualized streaming.
 */
export function parseMarkdownAstCached(markdown: string): CachedMarkdownAstResult {
  const existing = astCache.get(markdown);
  if (existing) {
    astCache.delete(markdown);
    astCache.set(markdown, existing);
    return {
      blocks: existing.blocks,
      blockKeys: existing.blockKeys,
      cacheHit: true
    };
  }

  let entry: CachedAstEntry;
  let incrementalPrefixHit = false;
  const splitIdx = findLastClosedTopLevelBoundary(markdown);

  if (splitIdx > 0) {
    const closedPrefix = markdown.slice(0, splitIdx);
    const activeTail = markdown.slice(splitIdx);
    let prefixEntry = closedPrefixCache.get(closedPrefix);
    if (prefixEntry) {
      closedPrefixCache.delete(closedPrefix);
      closedPrefixCache.set(closedPrefix, prefixEntry);
      incrementalPrefixHit = true;
    } else {
      prefixEntry = buildEntryFromBlocks(parseMarkdownAst(closedPrefix));
      storePrefixCache(closedPrefix, prefixEntry);
    }

    const tailEntry = activeTail.length > 0
      ? buildEntryFromBlocks(parseMarkdownAst(activeTail), prefixEntry.keyCounts)
      : { blocks: [], blockKeys: [], keyCounts: prefixEntry.keyCounts };
    entry = {
      blocks:
        tailEntry.blocks.length > 0
          ? [...prefixEntry.blocks, ...tailEntry.blocks]
          : prefixEntry.blocks,
      blockKeys:
        tailEntry.blockKeys.length > 0
          ? [...prefixEntry.blockKeys, ...tailEntry.blockKeys]
          : prefixEntry.blockKeys,
      keyCounts: tailEntry.keyCounts
    };
  } else {
    entry = buildEntryFromBlocks(parseMarkdownAst(markdown));
  }

  if (markdown.length <= 200_000) {
    if (astCache.size >= MAX_AST_CACHE_ENTRIES) {
      const oldestKey = astCache.keys().next().value;
      if (oldestKey !== undefined) {
        astCache.delete(oldestKey);
      }
    }
    astCache.set(markdown, entry);
  }

  return {
    blocks: entry.blocks,
    blockKeys: entry.blockKeys,
    cacheHit: false,
    ...(incrementalPrefixHit ? { incrementalPrefixHit: true } : {})
  };
}

export function clearMarkdownAstCache(): void {
  astCache.clear();
  closedPrefixCache.clear();
}
