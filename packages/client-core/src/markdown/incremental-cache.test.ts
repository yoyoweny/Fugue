import { describe, expect, it } from 'vitest';
import {
  clearMarkdownAstCache,
  parseMarkdownAst,
  parseMarkdownAstCached
} from './index.js';

describe('Phase 4 — Incremental Closed-Block Markdown AST Cache', () => {
  it('reuses closed top-level prefix blocks during streaming appends with 100% AST parity', () => {
    clearMarkdownAstCache();

    const closedPrefix = [
      '# Streaming Architecture Report',
      '',
      'Here is the verified implementation summary across all layers:',
      '',
      '```ts',
      ...Array.from({ length: 80 }, (_, idx) => `export const line_${idx} = ${idx} * 2;`),
      '```',
      '',
      '| Layer | Latency | Status |',
      '| --- | --- | --- |',
      '| Protocol | 0.2ms | Ready |',
      '| Desktop | 16ms | Ready |',
      ''
    ].join('\n');

    const step1 = `${closedPrefix}\nStreaming tail paragraph token 1`;
    const step2 = `${closedPrefix}\nStreaming tail paragraph token 1 token 2 **bold**`;
    const step3 = `${closedPrefix}\nStreaming tail paragraph token 1 token 2 **bold** and \`inline_code\``;

    const first = parseMarkdownAstCached(step1);
    expect(first.cacheHit).toBe(false);

    const second = parseMarkdownAstCached(step2);
    expect(second.cacheHit).toBe(false);
    expect(second.incrementalPrefixHit).toBe(true);
    expect(second.blocks).toEqual(parseMarkdownAst(step2));

    // Closed prefix block objects & keys stay strictly referentially identical!
    expect(second.blocks[0]).toBe(first.blocks[0]);
    expect(second.blockKeys[0]).toBe(first.blockKeys[0]);

    const third = parseMarkdownAstCached(step3);
    expect(third.incrementalPrefixHit).toBe(true);
    expect(third.blocks).toEqual(parseMarkdownAst(step3));
    expect(third.blocks[0]).toBe(first.blocks[0]);

    // Exact repeat hits full-text LRU cache immediately
    const repeat = parseMarkdownAstCached(step3);
    expect(repeat.cacheHit).toBe(true);
  });

  it('never splits inside an unclosed fenced code block', () => {
    clearMarkdownAstCache();

    const openFence1 =
      'Introductory paragraph with enough content to exceed the incremental prefix threshold cleanly for streaming cache verification.\n\n```ts\nconst a = 1;\n\nconst b = 2;';
    const openFence2 = `${openFence1}\nconst c = 3;`;

    const r1 = parseMarkdownAstCached(openFence1);
    const r2 = parseMarkdownAstCached(openFence2);

    expect(r2.blocks).toEqual(parseMarkdownAst(openFence2));
    // Prefix before the fenced code block is still safely reused!
    expect(r2.blocks[0]).toBe(r1.blocks[0]);
    expect(r2.blocks[1]?.type).toBe('code_block');
  });
});
