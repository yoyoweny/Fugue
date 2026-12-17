import { parseMarkdownAst } from './block-parser.js';
import type { MarkdownBlockNode } from './types.js';

export interface CachedMarkdownAstResult {
  blocks: MarkdownBlockNode[];
  blockKeys: string[];
  cacheHit: boolean;
}

const MAX_AST_CACHE_ENTRIES = 256;
const astCache = new Map<string, Omit<CachedMarkdownAstResult, 'cacheHit'>>();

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

/**
 * Memoized Markdown AST parser with stable per-block content keys for 60fps virtualized streaming.
 */
export function parseMarkdownAstCached(markdown: string): CachedMarkdownAstResult {
  const existing = astCache.get(markdown);
  if (existing) {
    // Refresh LRU recency
    astCache.delete(markdown);
    astCache.set(markdown, existing);
    return {
      blocks: existing.blocks,
      blockKeys: existing.blockKeys,
      cacheHit: true
    };
  }

  const blocks = parseMarkdownAst(markdown);
  const seenCounts = new Map<string, number>();
  const blockKeys = blocks.map((block) => {
    const base = `${block.type}_${fnv1aHex(buildBlockSignature(block))}`;
    const count = seenCounts.get(base) ?? 0;
    seenCounts.set(base, count + 1);
    return `${base}_${count}`;
  });

  if (markdown.length <= 200_000) {
    if (astCache.size >= MAX_AST_CACHE_ENTRIES) {
      const oldestKey = astCache.keys().next().value;
      if (oldestKey !== undefined) {
        astCache.delete(oldestKey);
      }
    }
    astCache.set(markdown, { blocks, blockKeys });
  }

  return { blocks, blockKeys, cacheHit: false };
}

export function clearMarkdownAstCache(): void {
  astCache.clear();
}
