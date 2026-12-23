import {
  parseMarkdownAst,
  type CachedMarkdownAstResult,
  type MarkdownBlockNode
} from '@fugue/client-core';

export * from '@fugue/client-core';

const MAX_CHUNK_CACHE_ENTRIES = 512;
const MAX_DOC_CACHE_ENTRIES = 128;

interface CachedChunkEntry {
  blocks: MarkdownBlockNode[];
  baseSignatures: string[];
}

const chunkAstCache = new Map<string, CachedChunkEntry>();
const fullDocCache = new Map<string, Omit<CachedMarkdownAstResult, 'cacheHit'>>();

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

function matchFenceDelimiter(line: string): { ch: '`' | '~'; len: number } | null {
  const m = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
  if (!m || !m[1]) return null;
  const seq = m[1];
  const ch = seq[0] === '~' ? '~' : '`';
  return { ch, len: seq.length };
}

function isClosingFenceDelimiter(line: string, ch: '`' | '~', minLen: number): boolean {
  const m = /^[ ]{0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!m || !m[1]) return false;
  return m[1][0] === ch && m[1].length >= minLen;
}

function isContinuationCandidate(trimmed: string, rawLine: string): boolean {
  if (/^(?:\t|  )/.test(rawLine)) return true;
  if (trimmed.startsWith('>')) return true;
  if (/^(?:[-*+]\s|\d+[.)]\s)/.test(trimmed)) return true;
  return false;
}

/**
 * Splits normalized Markdown into immutable closed prefix chunks and one mutable
 * trailing block so streaming deltas only re-parse the active tail block.
 */
export function splitMarkdownClosedChunks(markdown: string): {
  closedChunks: string[];
  tailChunk: string;
} {
  if (!markdown) return { closedChunks: [], tailChunk: '' };
  const normalized = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const splitPoints: number[] = [0];
  let fence: { ch: '`' | '~'; len: number } | null = null;
  let mathMode: '$$' | '\\[' | null = null;
  let sawBlankSinceLastLine = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (fence) {
      if (isClosingFenceDelimiter(line, fence.ch, fence.len)) {
        fence = null;
      }
      sawBlankSinceLastLine = false;
      continue;
    }

    if (mathMode) {
      if ((mathMode === '$$' && trimmed.endsWith('$$')) || (mathMode === '\\[' && trimmed.endsWith('\\]'))) {
        mathMode = null;
      }
      sawBlankSinceLastLine = false;
      continue;
    }

    if (!trimmed) {
      sawBlankSinceLastLine = true;
      continue;
    }

    if (sawBlankSinceLastLine && i > splitPoints[splitPoints.length - 1]! && !isContinuationCandidate(trimmed, line)) {
      splitPoints.push(i);
    }
    sawBlankSinceLastLine = false;

    const openFence = matchFenceDelimiter(line);
    if (openFence) {
      fence = openFence;
      continue;
    }

    if (trimmed === '$$' || (trimmed.startsWith('$$') && !trimmed.endsWith('$$'))) {
      mathMode = '$$';
    } else if (trimmed === '\\[' || (trimmed.startsWith('\\[') && !trimmed.endsWith('\\]'))) {
      mathMode = '\\[';
    }
  }

  const closedChunks: string[] = [];
  for (let s = 0; s < splitPoints.length - 1; s += 1) {
    const chunk = lines.slice(splitPoints[s], splitPoints[s + 1]).join('\n');
    if (chunk.trim()) closedChunks.push(chunk);
  }
  const tailChunk = lines.slice(splitPoints[splitPoints.length - 1] ?? 0).join('\n');
  return { closedChunks, tailChunk };
}

function getOrParseChunk(chunk: string, cacheable: boolean): CachedChunkEntry {
  const cached = chunkAstCache.get(chunk);
  if (cached) {
    chunkAstCache.delete(chunk);
    chunkAstCache.set(chunk, cached);
    return cached;
  }

  const blocks = parseMarkdownAst(chunk);
  const baseSignatures = blocks.map((block) => `${block.type}_${fnv1aHex(buildBlockSignature(block))}`);
  const entry: CachedChunkEntry = { blocks, baseSignatures };

  if (cacheable && chunk.length <= 40_000) {
    if (chunkAstCache.size >= MAX_CHUNK_CACHE_ENTRIES) {
      const oldest = chunkAstCache.keys().next().value;
      if (oldest !== undefined) chunkAstCache.delete(oldest);
    }
    chunkAstCache.set(chunk, entry);
  }
  return entry;
}

/**
 * Clears internal Markdown AST caches (used by tests & Settings cache cleanup).
 */
export function clearMarkdownAstCaches(): void {
  chunkAstCache.clear();
  fullDocCache.clear();
}

/**
 * Incremental Markdown AST parser & cache.
 * Caches every closed historical block individually so high-frequency streaming
 * tokens only re-parse the trailing unclosed block while preserving stable React keys.
 */
export function parseMarkdownAstCached(markdown: string): CachedMarkdownAstResult {
  const exactDoc = fullDocCache.get(markdown);
  if (exactDoc) {
    fullDocCache.delete(markdown);
    fullDocCache.set(markdown, exactDoc);
    return {
      blocks: exactDoc.blocks,
      blockKeys: exactDoc.blockKeys,
      cacheHit: true
    };
  }

  const { closedChunks, tailChunk } = splitMarkdownClosedChunks(markdown);
  const blocks: MarkdownBlockNode[] = [];
  const rawSignatures: string[] = [];

  for (let i = 0; i < closedChunks.length; i += 1) {
    const parsed = getOrParseChunk(closedChunks[i]!, true);
    for (let j = 0; j < parsed.blocks.length; j += 1) {
      blocks.push(parsed.blocks[j]!);
      rawSignatures.push(parsed.baseSignatures[j]!);
    }
  }

  if (tailChunk.trim()) {
    const tailParsed = getOrParseChunk(tailChunk, false);
    for (let j = 0; j < tailParsed.blocks.length; j += 1) {
      blocks.push(tailParsed.blocks[j]!);
      rawSignatures.push(tailParsed.baseSignatures[j]!);
    }
  }

  const seenCounts = new Map<string, number>();
  const blockKeys = rawSignatures.map((base) => {
    const count = seenCounts.get(base) ?? 0;
    seenCounts.set(base, count + 1);
    return `${base}_${count}`;
  });

  if (markdown.length <= 200_000) {
    if (fullDocCache.size >= MAX_DOC_CACHE_ENTRIES) {
      const oldestKey = fullDocCache.keys().next().value;
      if (oldestKey !== undefined) fullDocCache.delete(oldestKey);
    }
    fullDocCache.set(markdown, { blocks, blockKeys });
  }

  return { blocks, blockKeys, cacheHit: false };
}
