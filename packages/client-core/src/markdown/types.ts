export type InlineSpan =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string; children: InlineSpan[] }
  | { type: 'italic'; text: string; children: InlineSpan[] }
  | { type: 'strikethrough'; text: string; children: InlineSpan[] }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; url: string; children: InlineSpan[] }
  | { type: 'math_inline'; expression: string; text: string };

export type MarkdownTableAlignment = 'left' | 'center' | 'right';

export interface MarkdownHeadingNode {
  type: 'heading';
  level: 1 | 2 | 3;
  rawLevel: 1 | 2 | 3 | 4 | 5 | 6;
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownParagraphNode {
  type: 'paragraph';
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownCodeBlockNode {
  type: 'code_block';
  language: string;
  code: string;
  lineCount: number;
}

export interface MarkdownListItem {
  spans: InlineSpan[];
  text: string;
  checked?: boolean;
  depth: 1 | 2 | 3;
  items: MarkdownListItem[];
}

export interface MarkdownListNode {
  type: 'list';
  ordered: boolean;
  start: number;
  items: MarkdownListItem[];
}

export interface MarkdownBlockquoteNode {
  type: 'blockquote';
  lines: InlineSpan[][];
  spans: InlineSpan[];
  text: string;
}

export interface MarkdownTableNode {
  type: 'table';
  headers: InlineSpan[][];
  alignments: MarkdownTableAlignment[];
  numericColumns: boolean[];
  rows: InlineSpan[][][];
}

export interface MarkdownMathBlockNode {
  type: 'math_block';
  expression: string;
  prettified: string;
}

export interface MarkdownThematicBreakNode {
  type: 'thematic_break';
}

export type MarkdownBlockNode =
  | MarkdownHeadingNode
  | MarkdownParagraphNode
  | MarkdownCodeBlockNode
  | MarkdownListNode
  | MarkdownBlockquoteNode
  | MarkdownTableNode
  | MarkdownMathBlockNode
  | MarkdownThematicBreakNode;
