export type SyntaxLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'rust'
  | 'go'
  | 'json'
  | 'css'
  | 'html'
  | 'yaml'
  | 'toml'
  | 'markdown'
  | 'shell'
  | 'sql'
  | 'plain';

export type SyntaxTokenType =
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'fn'
  | 'type'
  | 'prop'
  | 'op'
  | 'plain';

export interface SyntaxToken {
  type: SyntaxTokenType;
  text: string;
}

export type MultilineSyntaxState =
  | { kind: 'none' }
  | { kind: 'block_comment'; close: string }
  | { kind: 'multiline_string'; quote: string };

export const MAX_HIGHLIGHT_LINES = 4500;
export const MAX_HIGHLIGHT_LINE_LENGTH = 1400;
